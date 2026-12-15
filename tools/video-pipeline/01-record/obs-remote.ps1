# OBS 远程控制（obs-websocket 5.x，端口 4455）
# 用法：
#   .\obs-remote.ps1 start     开始录制
#   .\obs-remote.ps1 stop      停止录制
#   .\obs-remote.ps1 status    查看状态（录制中/时长/掉帧）
param([Parameter(Mandatory=$true)][ValidateSet('start','stop','status')][string]$Action)

$ErrorActionPreference = 'Stop'
$uri = 'ws://127.0.0.1:4455'
# 密码不要写进脚本：先设环境变量 OBS_WSS_PWD，或临时用 -Pwd 覆盖
$pwd_ = $(if ($env:OBS_WSS_PWD) { $env:OBS_WSS_PWD } else { throw '未设置环境变量 OBS_WSS_PWD（OBS 工具→WebSocket 服务器设置里的密码）' })

$ws = [System.Net.WebSockets.ClientWebSocket]::new()
$ws.ConnectAsync([Uri]$uri, [Threading.CancellationToken]::None).Wait(8000) | Out-Null
$buf = New-Object byte[] 65536

function Receive-Msg {
    $seg = [ArraySegment[byte]]::new($buf)
    $sb = New-Object System.Text.StringBuilder
    do {
        $r = $ws.ReceiveAsync($seg, [Threading.CancellationToken]::None).Result
        $sb.Append([Text.Encoding]::UTF8.GetString($buf, 0, $r.Count)) | Out-Null
    } while (-not $r.EndOfMessage)
    return $sb.ToString() | ConvertFrom-Json
}
function Send-Msg($obj) {
    $bytes = [Text.Encoding]::UTF8.GetBytes(($obj | ConvertTo-Json -Depth 8 -Compress))
    $ws.SendAsync([ArraySegment[byte]]::new($bytes), 'Text', $true, [Threading.CancellationToken]::None).Wait(8000) | Out-Null
}
function Sha256-B64([string]$s) {
    $h = [Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($s))
    return [Convert]::ToBase64String($h)
}

# Hello
$hello = Receive-Msg
if ($hello.op -ne 0) { throw "握手异常：$($hello | ConvertTo-Json -Compress)" }
$auth = $null
if ($hello.d.authentication) {
    $secret = Sha256-B64 ($pwd_ + $hello.d.authentication.salt)
    $auth = Sha256-B64 ($secret + $hello.d.authentication.challenge)
}
Send-Msg @{ op = 1; d = @{ rpcVersion = 1; authentication = $auth; eventSubscriptions = 0 } }

$identified = Receive-Msg
if ($identified.op -ne 2) { throw "认证失败：$($identified | ConvertTo-Json -Compress)" }

$reqType = switch ($Action) {
    'start'  { 'StartRecord' }
    'stop'   { 'StopRecord' }
    'status' { 'GetRecordStatus' }
}
Send-Msg @{ op = 6; d = @{ requestType = $reqType; requestId = 'r1' } }

while ($true) {
    $m = Receive-Msg
    if ($m.op -eq 7 -and $m.d.requestId -eq 'r1') {
        if (-not $m.d.requestStatus.result) { throw "请求失败：$($m.d.requestStatus | ConvertTo-Json -Compress)" }
        $m.d.responseData | ConvertTo-Json -Depth 6
        break
    }
}
$ws.CloseAsync('NormalClosure', '', [Threading.CancellationToken]::None).Wait(3000) | Out-Null

