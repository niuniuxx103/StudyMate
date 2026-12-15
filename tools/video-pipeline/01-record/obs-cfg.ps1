param(
  [string]$Dir = 'D:/伴学/release/video/raw'
)
$ErrorActionPreference = 'Stop'
$pwd_ = $env:OBS_WSS_PWD
if (-not $pwd_) { throw '未设置 $env:OBS_WSS_PWD' }

$uri = 'ws://127.0.0.1:4455'
$ws  = [System.Net.WebSockets.ClientWebSocket]::new()
$ws.ConnectAsync([Uri]$uri, [Threading.CancellationToken]::None).Wait(8000) | Out-Null

function Recv {
  param($ms, $token)
  $buf = New-Object byte[] 8192
  $seg = [ArraySegment[byte]]::new($buf)
  $t = $ws.ReceiveAsync($seg, $token)
  $ms.Write($buf, 0, $t.Result.Count)
  if (-not $t.Result.EndOfMessage) { throw '分片消息未处理' }
  [Text.Encoding]::UTF8.GetString($ms.ToArray())
}
function SendJson($ms, $obj, $token) {
  $json = $obj | ConvertTo-Json -Depth 8 -Compress
  $bytes = [Text.Encoding]::UTF8.GetBytes($json)
  $ws.SendAsync([ArraySegment[byte]]::new($bytes), [System.Net.WebSockets.WebSocketMessageType]::Text, $true, $token).GetAwaiter().GetResult()
}

$token = [Threading.CancellationToken]::None
$ms = [IO.MemoryStream]::new()
$hello = Recv $ms $token | ConvertFrom-Json
$ms.SetLength(0)

if ($hello.d.authentication) {
  $salt = $hello.d.authentication.salt
  $chal = $hello.d.authentication.challenge
  $sha  = [Security.Cryptography.SHA256]::Create()
  $b1 = [Convert]::ToBase64String($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($pwd_ + $salt)))
  $auth = [Convert]::ToBase64String($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($b1 + $chal)))
} else { $auth = $null }

$ident = @{ op = 1; d = @{ rpcVersion = 1 } }
if ($auth) { $ident.d.authentication = $auth }
SendJson $ms $ident $token
$identified = Recv $ms $token | ConvertFrom-Json
$ms.SetLength(0)

$script:n = 0
function Req([string]$type, $data) {
  $script:n++
  $id = "c$($script:n)"
  $o = @{ op = 6; d = @{ requestType = $type; requestId = $id } }
  if ($data) { $o.d.requestData = $data }
  SendJson $ms $o $token
  while ($true) {
    $msg = Recv $ms $token | ConvertFrom-Json
    $ms.SetLength(0)
    if ($msg.op -eq 7 -and $msg.d.requestId -eq $id) {
      return [pscustomobject]@{ type = $type; ok = $msg.d.requestStatus.result; comment = $msg.d.requestStatus.comment }
    }
  }
}

$res = @()
$res += Req 'SetRecordDirectory' @{ recordDirectory = $Dir }
$res += Req 'SetProfileParameter' @{ profileName = '未命名'; parameterCategory = 'SimpleOutput'; parameterName = 'FilePath'; parameterValue = $Dir }
$res += Req 'SetProfileParameter' @{ profileName = '未命名'; parameterCategory = 'SimpleOutput'; parameterName = 'RecFormat2'; parameterValue = 'mkv' }
$res += Req 'SetProfileParameter' @{ profileName = '未命名'; parameterCategory = 'SimpleOutput'; parameterName = 'VBitrate'; parameterValue = '40000' }
$res += Req 'SetProfileParameter' @{ profileName = '未命名'; parameterCategory = 'AdvOut'; parameterName = 'RecFilePath'; parameterValue = $Dir }
$res += Req 'SaveProfile' @{ profileName = '未命名' }
$res | ForEach-Object { '{0,-22} {1} {2}' -f $_.type, $_.ok, $_.comment }
$ws.Dispose()
