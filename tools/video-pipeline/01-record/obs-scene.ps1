param(
  [string]$Scene = '场景'
)
$ErrorActionPreference = 'Stop'
$pwd_ = $env:OBS_WSS_PWD
$ws = [System.Net.WebSockets.ClientWebSocket]::new()
$ws.ConnectAsync([Uri]'ws://127.0.0.1:4455', [Threading.CancellationToken]::None).GetAwaiter().GetResult()
$token = [Threading.CancellationToken]::None

function Recv {
  $buf = New-Object byte[] 8192
  $seg = [ArraySegment[byte]]::new($buf)
  $ms = [IO.MemoryStream]::new()
  do {
    $t = $ws.ReceiveAsync($seg, $token).GetAwaiter().GetResult()
    $ms.Write($buf, 0, $t.Count)
  } while (-not $t.EndOfMessage)
  [Text.Encoding]::UTF8.GetString($ms.ToArray())
}
function SendJson($obj) {
  $bytes = [Text.Encoding]::UTF8.GetBytes(($obj | ConvertTo-Json -Depth 10 -Compress))
  $ws.SendAsync([ArraySegment[byte]]::new($bytes), [System.Net.WebSockets.WebSocketMessageType]::Text, $true, $token).GetAwaiter().GetResult() | Out-Null
}

$hello = Recv | ConvertFrom-Json
if ($hello.d.authentication) {
  $sha = [Security.Cryptography.SHA256]::Create()
  $b1 = [Convert]::ToBase64String($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($pwd_ + $hello.d.authentication.salt)))
  $auth = [Convert]::ToBase64String($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($b1 + $hello.d.authentication.challenge)))
  SendJson @{ op = 1; d = @{ rpcVersion = 1; authentication = $auth } }
} else { SendJson @{ op = 1; d = @{ rpcVersion = 1 } } }
Recv | Out-Null

$n = 0
function Req([string]$type, $data) {
  Set-Variable -Name n -Value ($n + 1) -Scope 1
  $id = "r$n"
  $o = @{ op = 6; d = @{ requestType = $type; requestId = $id } }
  if ($data) { $o.d.requestData = $data }
  SendJson $o
  while ($true) {
    $m = Recv | ConvertFrom-Json
    if ($m.op -eq 7 -and $m.d.requestId -eq $id) { return $m.d }
  }
}

$list = Req 'GetSceneList'
$items = Req 'GetSceneItemList' @{ sceneName = $Scene }
$kinds = @{}
foreach ($i in $items.responseData.sceneItems) { $kinds[$i.inputKind] = $i.sceneItemId; "{0}  id={1}" -f $i.sourceName, $i.sceneItemId }

if ($kinds.ContainsKey('monitor_capture')) {
  $u = Req 'SetInputSettings' @{ inputName = '显示器采集'; inputSettings = @{ monitor = 0; method = 1; capture_cursor = $true }; overlay = $true }
  "更新显示器采集设置 -> $($u.requestStatus.result)"
} else {
  $c = Req 'CreateInput' @{ sceneName = $Scene; inputName = '显示器采集'; inputKind = 'monitor_capture'; inputSettings = @{ monitor = 0; method = 1; capture_cursor = $true } }
  "CreateInput -> $($c.requestStatus.result) $($c.requestStatus.comment)"
  $sid = $c.responseData.sceneItemId
  $t = Req 'SetSceneItemTransform' @{ sceneName = $Scene; sceneItemId = $sid; sceneItemTransform = @{ positionX = 0; positionY = 0; boundsType = 'OBS_BOUNDS_STRETCH'; boundsWidth = 2560; boundsHeight = 1600; boundsAlignment = 0; alignment = 5 } }
  "transform -> $($t.requestStatus.result)"
}
$v = Req 'GetVideoSettings'
"canvas {0}x{1} out {2}x{3}" -f $v.responseData.baseWidth, $v.responseData.baseHeight, $v.responseData.outputWidth, $v.responseData.outputHeight
$ws.Dispose()
