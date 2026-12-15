. 'D:\伴学\tools\video-pipeline\01-record\ctx.ps1'

Add-Type -AssemblyName System.Windows.Forms

function TypeUni([string]$text, [int]$gap = 28) {
  foreach ($ch in $text.ToCharArray()) {
    $code = [int]$ch
    [CX]::keybd_event(0, [byte]([math]::Min($code, 255)), 0x0004, [UIntPtr]::Zero)
    [CX]::keybd_event(0, [byte]([math]::Min($code, 255)), 0x0004 -bor 0x0002, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds $gap
  }
}

Go 900 845 400
Start-Sleep -Milliseconds 500
TypeUni 'test 中文 123'
Start-Sleep -Milliseconds 800
Shot 'v14'