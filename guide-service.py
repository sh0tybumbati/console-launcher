#!/usr/bin/env python3
"""Gamepad service for the console launcher (pure stdlib, no sudo/extra packages).
 1. Guide button (or Select+Start) -> tells the launcher to come back.
 2. Turns the pad into a virtual keyboard + mouse so every app is controllable:
      d-pad / left stick = arrows     A = Enter     B = Esc     X = Space   Y = F
      right stick = mouse             RB / R3 = left click      LB = right click
    The launcher sends 'mode off' (e.g. for Steam, which has its own controller
    handling) and 'mode on' on stdin."""
import fcntl, glob, os, selectors, socket, struct, subprocess, sys, time

EV_SYN, EV_KEY, EV_REL, EV_ABS = 0, 1, 2, 3
BTN_A, BTN_B, BTN_X, BTN_Y, BTN_LB, BTN_RB = 304, 305, 307, 308, 310, 311
BTN_SELECT, BTN_START, BTN_MODE, BTN_R3 = 314, 315, 316, 318
ABS_X, ABS_Y, ABS_Z, ABS_RZ, ABS_HAT0X, ABS_HAT0Y = 0, 1, 2, 5, 16, 17
ABS_GAS, ABS_BRAKE, BTN_TL2, BTN_TR2 = 9, 10, 312, 313   # right / left trigger (analog axes and/or buttons)
KEY_ESC, KEY_ENTER, KEY_SPACE, KEY_F = 1, 28, 57, 33
KEY_F13 = 183   # bound to 'raise launcher' in session/labwc/rc.xml
KEY_UP, KEY_LEFT, KEY_RIGHT, KEY_DOWN = 103, 105, 106, 108
REL_X, REL_Y = 0, 1

# US layout, for typing on-screen-keyboard text into native apps: char -> (keycode, shift)
KEY_LSHIFT, KEY_BACKSPACE, KEY_TAB = 42, 14, 15
TYPE_MAP = {}
for row, codes in (('1234567890', range(2, 12)), ('qwertyuiop', range(16, 26)), ('asdfghjkl', range(30, 39)), ('zxcvbnm', range(44, 51))):
    for ch, c in zip(row, codes):
        TYPE_MAP[ch] = (c, False)
        if ch.isalpha(): TYPE_MAP[ch.upper()] = (c, True)
for ch, c, sh in (('!', 2, 1), ('@', 3, 1), ('#', 4, 1), ('$', 5, 1), ('%', 6, 1), ('^', 7, 1), ('&', 8, 1), ('*', 9, 1), ('(', 10, 1), (')', 11, 1),
                  ('-', 12, 0), ('_', 12, 1), ('=', 13, 0), ('+', 13, 1), ('[', 26, 0), ('{', 26, 1), (']', 27, 0), ('}', 27, 1),
                  (';', 39, 0), (':', 39, 1), ("'", 40, 0), ('"', 40, 1), ('`', 41, 0), ('~', 41, 1), ('\\', 43, 0), ('|', 43, 1),
                  (',', 51, 0), ('<', 51, 1), ('.', 52, 0), ('>', 52, 1), ('/', 53, 0), ('?', 53, 1), (' ', 57, 0), ('\n', 28, 0), ('\t', 15, 0)):
    TYPE_MAP[ch] = (c, bool(sh))
TAP_KEYS = {'Backspace': KEY_BACKSPACE, 'Enter': 28, 'Left': 105, 'Right': 106, 'Tab': KEY_TAB, 'Escape': 1}
BTN_LEFT, BTN_RIGHT = 272, 273

BUTTON_KEYS = {BTN_A: KEY_ENTER, BTN_B: KEY_ESC, BTN_X: KEY_SPACE, BTN_Y: KEY_F,
               BTN_RB: BTN_LEFT, BTN_R3: BTN_LEFT, BTN_LB: BTN_RIGHT}
FMT = 'llHHi'; SIZE = struct.calcsize(FMT)
SOCK = os.path.join(os.environ.get('XDG_RUNTIME_DIR', '/tmp'), 'console-launcher.sock')
VNAMES = (b'ConsoleLauncher Keyboard', b'ConsoleLauncher Mouse')
MOUSE_SPEED = 900.0      # pixels/second at full deflection

# ---------- virtual devices via uinput ----------
class VDev:
    def __init__(self, name, keys, rels):
        self.fd = os.open('/dev/uinput', os.O_WRONLY)
        fcntl.ioctl(self.fd, 0x40045564, EV_KEY)
        for k in keys: fcntl.ioctl(self.fd, 0x40045565, k)
        if rels:
            fcntl.ioctl(self.fd, 0x40045564, EV_REL)
            for r in rels: fcntl.ioctl(self.fd, 0x40045566, r)
        os.write(self.fd, struct.pack('80sHHHHi', name.ljust(80, b'\0'), 3, 0x1209, 0xC0DE, 1, 0) + b'\0' * (4 * 64 * 4))
        fcntl.ioctl(self.fd, 0x5501)
    def emit(self, t, c, v): os.write(self.fd, struct.pack(FMT, 0, 0, t, c, v))
    def sync(self): self.emit(EV_SYN, 0, 0)

try:
    kbd = VDev(VNAMES[0], sorted({KEY_ESC, KEY_ENTER, KEY_SPACE, KEY_F, KEY_UP, KEY_LEFT, KEY_RIGHT, KEY_DOWN, KEY_F13, KEY_LSHIFT}
                                 | {c for c, _ in TYPE_MAP.values()} | set(TAP_KEYS.values())), [])
    mouse = VDev(VNAMES[1], [BTN_LEFT, BTN_RIGHT], [REL_X, REL_Y])
except OSError as e:
    print('uinput unavailable, mapper disabled:', e, file=sys.stderr, flush=True)
    kbd = mouse = None

mapping_on = True
blank_on = False        # screen is off: the first press only wakes it (and is not passed on)
last_act = 0.0
def activity():         # tell the launcher someone is using a pad (screen-off timer), at most every 3 s
    global last_act
    if time.time() - last_act > 3: last_act = time.time(); notify(b'act')
start_at = 0.0; start_fired = False   # hold Menu (Start) for a second = Home
osk_on = False          # on-screen keyboard open: pad presses go to it instead of becoming keys
held_keys = set()
OSK_PAD = {KEY_UP: 'up', KEY_DOWN: 'down', KEY_LEFT: 'left', KEY_RIGHT: 'right',
           KEY_ENTER: 'a', KEY_ESC: 'b', KEY_SPACE: 'x', KEY_F: 'y', BTN_LEFT: 'rb', BTN_RIGHT: 'lb'}
def press(dev, code, down):
    if osk_on and code in OSK_PAD:
        if down: notify(b'pad ' + OSK_PAD[code].encode())
        return
    if not dev or (down and not mapping_on): return
    if down == (code in held_keys): return
    (held_keys.add if down else held_keys.discard)(code)
    dev.emit(EV_KEY, code, 1 if down else 0); dev.sync()

def tap(code, shift=False):
    if not kbd: return
    if shift: kbd.emit(EV_KEY, KEY_LSHIFT, 1)
    kbd.emit(EV_KEY, code, 1); kbd.sync(); kbd.emit(EV_KEY, code, 0)
    if shift: kbd.emit(EV_KEY, KEY_LSHIFT, 0)
    kbd.sync()

def type_text(text):
    for ch in text:
        if ch in TYPE_MAP: tap(*TYPE_MAP[ch]); time.sleep(0.004)

def release_all():
    for c in list(held_keys): press(mouse if c in (BTN_LEFT, BTN_RIGHT) else kbd, c, False)

# ---------- gamepad discovery ----------
def key_bits(event):
    try: words = open(f'/sys/class/input/{event}/device/capabilities/key').read().split()
    except OSError: return 0
    bits = 0
    for i, w in enumerate(reversed(words)): bits |= int(w, 16) << (64 * i)
    return bits

def is_gamepad(event):
    try: name = open(f'/sys/class/input/{event}/device/name', 'rb').read().strip()
    except OSError: return False
    if name in VNAMES: return False
    b = key_bits(event)
    return bool(b >> 304 & 1 and (b >> BTN_MODE & 1 or b >> BTN_START & 1))

def absinfo(fd, code):
    buf = bytearray(24)
    fcntl.ioctl(fd, 0x80184540 + code, buf)
    _, mn, mx, _, _, _ = struct.unpack('6i', buf)
    return mn, mx

def log(*a): print('[pad]', time.strftime('%H:%M:%S'), *a, file=sys.stderr, flush=True)

def notify(msg=b'home'):
    try:
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.settimeout(1); s.connect(SOCK); s.sendall(msg + b'\n'); s.close()
    except OSError: pass

sel = selectors.DefaultSelector()
devs = {}        # path -> dict(file, held, ranges)
rstick = {ABS_Z: 0.0, ABS_RZ: 0.0}   # normalized right stick (latest from any pad)
last_home = 0.0
acc = [0.0, 0.0]
trig = {'lt': False, 'rt': False}      # triggers held (volume down / up)
vol_next = 0.0
def volume_tick(now):
    global vol_next
    d = (1 if trig['rt'] else 0) - (1 if trig['lt'] else 0)
    if not d or not mapping_on or now < vol_next: return
    vol_next = now + 0.12
    try:
        subprocess.Popen(['wpctl', 'set-volume', '-l', '1.0', '@DEFAULT_AUDIO_SINK@', '3%+' if d > 0 else '3%-'],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError:
        return
    notify(b'vol')    # launcher reads the new level and shows the indicator

def rescan():
    for path in glob.glob('/dev/input/event*'):
        if path in devs or not is_gamepad(os.path.basename(path)): continue
        try:
            f = open(path, 'rb', buffering=0); os.set_blocking(f.fileno(), False)
            rng = {}
            for a in (ABS_X, ABS_Y, ABS_Z, ABS_RZ, ABS_GAS, ABS_BRAKE):
                try: rng[a] = absinfo(f.fileno(), a)
                except OSError: pass
        except OSError: continue
        devs[path] = {'f': f, 'held': set(), 'rng': rng, 'dir': {}}
        try: log('gamepad connected:', open(f'/sys/class/input/{os.path.basename(path)}/device/name').read().strip(), path)
        except OSError: pass
        sel.register(f, selectors.EVENT_READ, path)

def drop(path):
    d = devs.pop(path, None)
    if not d: return
    try: sel.unregister(d['f']); d['f'].close()
    except Exception: pass
    release_all(); rstick[ABS_Z] = rstick[ABS_RZ] = 0.0; trig['lt'] = trig['rt'] = False

def norm(d, code, v):
    mn, mx = d['rng'][code]; mid = (mn + mx) / 2; half = max((mx - mn) / 2, 1)
    return max(-1.0, min(1.0, (v - mid) / half))

def set_dir(d, axis, neg_key, pos_key, value, on_thr=0.55, off_thr=0.35):
    cur = d['dir'].get(axis, 0)
    new = cur
    if cur == 0: new = -1 if value <= -on_thr else (1 if value >= on_thr else 0)
    elif abs(value) < off_thr or (value > 0) != (cur > 0): new = 0 if abs(value) < off_thr else (1 if value > 0 else -1)
    if new != cur:
        if cur: press(kbd, neg_key if cur < 0 else pos_key, False)
        if new: press(kbd, neg_key if new < 0 else pos_key, True)
        d['dir'][axis] = new

def handle(d, t, code, value):
    global last_home, last_act, start_at, start_fired
    if t == EV_KEY and value == 1: activity()
    elif t == EV_ABS and code in (ABS_HAT0X, ABS_HAT0Y) and value: activity()
    elif t == EV_ABS and code in (ABS_X, ABS_Y) and code in d['rng'] and abs(norm(d, code, value)) > 0.6: activity()
    if blank_on:
        if t == EV_KEY and value == 1: last_act = 0; activity()   # wake now, swallow the press
        return
    if t == EV_KEY and code == BTN_START:
        if value == 1 and BTN_SELECT not in d['held']: start_at, start_fired = time.time(), False
        elif value == 0: start_at = 0.0
    if t == EV_KEY:
        if value: d['held'].add(code)
        else: d['held'].discard(code)
        if code == BTN_SELECT and value == 1: d['combo'] = False
        if value == 1 and (code == BTN_MODE or (code in (BTN_SELECT, BTN_START) and {BTN_SELECT, BTN_START} <= d['held'])):
            if time.time() - last_home > 0.8: last_home = time.time(); log('home button'); notify()
            d['combo'] = True; start_at = 0.0
        # Select tapped on its own toggles the on-screen keyboard; Start is Enter while it is open.
        if code == BTN_SELECT and value == 0 and not d.get('combo'): notify(b'osk')
        if code == BTN_START and value == 1 and osk_on and BTN_SELECT not in d['held']: notify(b'pad start')
        if code == BTN_TL2: trig['lt'] = bool(value)
        elif code == BTN_TR2: trig['rt'] = bool(value)
        if code in BUTTON_KEYS:
            dev = mouse if BUTTON_KEYS[code] in (BTN_LEFT, BTN_RIGHT) else kbd
            press(dev, BUTTON_KEYS[code], bool(value))
    elif t == EV_ABS:
        if code == ABS_HAT0X: set_dir(d, 'hx', KEY_LEFT, KEY_RIGHT, float(value), 0.5, 0.5)
        elif code == ABS_HAT0Y: set_dir(d, 'hy', KEY_UP, KEY_DOWN, float(value), 0.5, 0.5)
        elif code == ABS_X: set_dir(d, 'lx', KEY_LEFT, KEY_RIGHT, norm(d, code, value))
        elif code == ABS_Y: set_dir(d, 'ly', KEY_UP, KEY_DOWN, norm(d, code, value))
        elif code in (ABS_Z, ABS_RZ): rstick[code] = norm(d, code, value)
        elif code in (ABS_GAS, ABS_BRAKE) and code in d['rng']:
            mn, mx = d['rng'][code]
            trig['rt' if code == ABS_GAS else 'lt'] = value > mn + 0.3 * (mx - mn)

def mouse_tick(dt):
    if not (mouse and mapping_on): return
    for i, ax in enumerate((ABS_Z, ABS_RZ)):
        v = rstick[ax]
        if abs(v) < 0.15: v = 0.0
        else: v = (abs(v) - 0.15) / 0.85 * (1 if v > 0 else -1); v *= abs(v)
        acc[i] += v * MOUSE_SPEED * dt
        step = int(acc[i]); acc[i] -= step
        if step: mouse.emit(EV_REL, REL_X if i == 0 else REL_Y, step)
    mouse.sync()

# launcher -> service control channel on stdin
global_ok = True
try:
    os.set_blocking(0, False); sel.register(0, selectors.EVENT_READ, 'stdin')
except (OSError, ValueError):
    pass   # stdin isn't a pipe (run by hand): no launcher control channel
inbuf = b''; next_scan = 0.0; lt = time.time()
while True:
    if time.time() >= next_scan: rescan(); next_scan = time.time() + 3
    moving = mapping_on and (any(abs(v) >= 0.15 for v in rstick.values()) or trig['lt'] or trig['rt'])
    if start_at and not start_fired and time.time() - start_at >= 1.0 and time.time() - last_home > 0.8:
        start_fired = True; last_home = time.time(); log('menu held: home'); notify()
    if start_at and not start_fired: moving = True        # wake up often enough to time the hold
    for key, _ in sel.select(timeout=0.01 if moving else 1):
        if key.data == 'stdin':
            try: chunk = os.read(0, 256)
            except BlockingIOError: continue
            if not chunk: release_all(); sys.exit(0)      # launcher exited
            inbuf += chunk
            while b'\n' in inbuf:
                line, inbuf = inbuf.split(b'\n', 1)
                if line.strip() == b'mode off': mapping_on = False; release_all(); trig['lt'] = trig['rt'] = False
                elif line.strip() == b'mode on': mapping_on = True
                elif line.strip() == b'blank on': blank_on = True; release_all()
                elif line.strip() == b'blank off': blank_on = False
                elif line.strip() == b'osk on': osk_on = True; release_all()
                elif line.strip() == b'osk off': osk_on = False
                elif line.startswith(b'type '): type_text(line[5:].decode('utf-8', 'ignore'))
                elif line.startswith(b'tap ') and line[4:].decode() in TAP_KEYS: tap(TAP_KEYS[line[4:].decode()])
                elif line.strip() == b'key home' and kbd:      # works even with mapping off (Steam)
                    log('pressing F13 (raise launcher)')
                    kbd.emit(EV_KEY, KEY_F13, 1); kbd.sync(); kbd.emit(EV_KEY, KEY_F13, 0); kbd.sync()
                elif line.startswith(b'speed '):
                    try: MOUSE_SPEED = max(200.0, min(3000.0, float(line.split()[1])))
                    except ValueError: pass
            continue
        path = key.data; d = devs.get(path)
        if not d: continue
        try: data = d['f'].read(SIZE * 64)
        except BlockingIOError: continue
        except OSError: drop(path); continue
        if not data: drop(path); continue
        for off in range(0, len(data) - SIZE + 1, SIZE):
            _, _, t, code, value = struct.unpack_from(FMT, data, off)
            handle(d, t, code, value)
    now = time.time()
    if moving: mouse_tick(now - lt); volume_tick(now)
    lt = now
