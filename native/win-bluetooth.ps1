# Bluetooth for the console launcher on Windows 10/11, via the built-in Windows Runtime APIs.
#   win-bluetooth.ps1 list           paired devices + adapter state
#   win-bluetooth.ps1 scan           nearby unpaired devices (takes several seconds)
#   win-bluetooth.ps1 pair <id>      pair ("just works" devices such as controllers)
#   win-bluetooth.ps1 unpair <id>
#   win-bluetooth.ps1 power on|off
# Prints one line of JSON.
param([string]$Cmd = 'list', [string]$Arg = '')
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
  function Await($op, [Type]$type) {
    $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
    if (-not $t.Wait(60000)) { throw 'timed out' }
    $t.Result
  }
  $null = [Windows.Devices.Enumeration.DeviceInformation,Windows.Devices.Enumeration,ContentType=WindowsRuntime]
  $null = [Windows.Devices.Enumeration.DevicePairingResult,Windows.Devices.Enumeration,ContentType=WindowsRuntime]
  $null = [Windows.Devices.Bluetooth.BluetoothDevice,Windows.Devices.Bluetooth,ContentType=WindowsRuntime]
  $null = [Windows.Devices.Bluetooth.BluetoothLEDevice,Windows.Devices.Bluetooth,ContentType=WindowsRuntime]
  $null = [Windows.Devices.Radios.Radio,Windows.System.Devices,ContentType=WindowsRuntime]
  $DI = [Windows.Devices.Enumeration.DeviceInformation]

  function Radio {
    $all = Await ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]])
    $all | Where-Object { $_.Kind -eq 'Bluetooth' } | Select-Object -First 1
  }

  function Find($paired, $details) {
    $out = @()
    $sels = @([Windows.Devices.Bluetooth.BluetoothDevice]::GetDeviceSelectorFromPairingState($paired),
              [Windows.Devices.Bluetooth.BluetoothLEDevice]::GetDeviceSelectorFromPairingState($paired))
    for ($i = 0; $i -lt 2; $i++) {
      $list = Await ($DI::FindAllAsync($sels[$i])) ([Windows.Devices.Enumeration.DeviceInformationCollection])
      foreach ($d in $list) {
        $kind = 'other'; $connected = $false
        if ($details) {
          try {
            if ($i -eq 0) {
              $b = Await ([Windows.Devices.Bluetooth.BluetoothDevice]::FromIdAsync($d.Id)) ([Windows.Devices.Bluetooth.BluetoothDevice])
              if ($b) {
                $connected = "$($b.ConnectionStatus)" -eq 'Connected'
                $minor = "$($b.ClassOfDevice.MinorClass)"; $major = "$($b.ClassOfDevice.MajorClass)"
                if ($minor -match 'Gamepad|Joystick') { $kind = 'gamepad' } elseif ($major -eq 'AudioVideo') { $kind = 'audio' } elseif ($major -eq 'Peripheral') { $kind = 'input' }
              }
            } else {
              $b = Await ([Windows.Devices.Bluetooth.BluetoothLEDevice]::FromIdAsync($d.Id)) ([Windows.Devices.Bluetooth.BluetoothLEDevice])
              if ($b) {
                $connected = "$($b.ConnectionStatus)" -eq 'Connected'
                if ($b.Appearance.Category -eq 15 -and @(3, 4) -contains $b.Appearance.SubCategory) { $kind = 'gamepad' }   # HID joystick / gamepad
              }
            }
          } catch {}
        }
        $out += @{ id = $d.Id; name = $d.Name; kind = $kind; paired = [bool]$paired; connected = $connected; named = [bool]$d.Name }
      }
    }
    , $out
  }

  switch ($Cmd) {
    'list' {
      $r = Radio
      if (-not $r) { $res = @{ available = $false; error = 'No Bluetooth adapter found' } }
      elseif ("$($r.State)" -ne 'On') { $res = @{ available = $true; enabled = $false; devices = @() } }
      else { $res = @{ available = $true; enabled = $true; devices = (Find $true $true) } }
    }
    'scan' { $res = @{ devices = (Find $false $false) } }
    'pair' {
      $d = Await ($DI::CreateFromIdAsync($Arg)) ([Windows.Devices.Enumeration.DeviceInformation])
      $p = Await ($d.Pairing.PairAsync()) ([Windows.Devices.Enumeration.DevicePairingResult])
      $s = "$($p.Status)"
      $res = @{ ok = ($s -eq 'Paired' -or $s -eq 'AlreadyPaired'); status = $s }
    }
    'unpair' {
      $d = Await ($DI::CreateFromIdAsync($Arg)) ([Windows.Devices.Enumeration.DeviceInformation])
      $u = Await ($d.Pairing.UnpairAsync()) ([Windows.Devices.Enumeration.DeviceUnpairingResult])
      $s = "$($u.Status)"
      $res = @{ ok = ($s -eq 'Unpaired' -or $s -eq 'AlreadyUnpaired'); status = $s }
    }
    'power' {
      $null = Await ([Windows.Devices.Radios.Radio]::RequestAccessAsync()) ([Windows.Devices.Radios.RadioAccessStatus])
      $r = Radio
      $s = Await ($r.SetStateAsync($(if ($Arg -eq 'on') { 'On' } else { 'Off' }))) ([Windows.Devices.Radios.RadioAccessStatus])
      $res = @{ ok = ("$s" -eq 'Allowed'); status = "$s" }
    }
    default { $res = @{ ok = $false; error = "unknown command $Cmd" } }
  }
} catch {
  $res = @{ ok = $false; available = $false; error = $_.Exception.Message }
}
[Console]::Out.WriteLine(($res | ConvertTo-Json -Compress -Depth 5))
