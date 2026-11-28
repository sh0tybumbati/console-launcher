// The implementation for this OS. Every module exposes the same things; platform/linux/index.js
// is the reference: wm, display, conn, idle, startPad, audio, network, temps, power, browser,
// isInstalled, killTree, fullscreen.
module.exports = require({ win32: './win32', darwin: './darwin' }[process.platform] || './linux');
