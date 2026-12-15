param([string]$Req, [string]$Json = '{}')
$uri='ws://127.0.0.1:4455'
if (-not $env:OBS_WSS_PWD) { throw '未设置环境变量 OBS_WSS_PWD' }
$pwd_=$env:OBS_WSS_PWD
$ws=[System.Net.WebSockets.ClientWebSocket]::new()
$ws.ConnectAsync([Uri]$uri,[Threading.CancellationToken]::None).Wait(8000)|Out-Null
$buf=New-Object byte[] 300000
function Rcv { $seg=[ArraySegment[byte]]::new($buf); $sb=New-Object Text.StringBuilder
 do{ $r=$ws.ReceiveAsync($seg,[Threading.CancellationToken]::None).Result; $sb.Append([Text.Encoding]::UTF8.GetString($buf,0,$r.Count))|Out-Null }while(-not $r.EndOfMessage)
 return $sb.ToString()|ConvertFrom-Json }
function Snd([string]$s){ $b=[Text.Encoding]::UTF8.GetBytes($s); $ws.SendAsync([ArraySegment[byte]]::new($b),'Text',$true,[Threading.CancellationToken]::None).Wait(8000)|Out-Null }
function S256([string]$s){ [Convert]::ToBase64String([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($s))) }
$h=Rcv
$auth=$null
if($h.d.authentication){ $auth=S256 ((S256 ($pwd_+$h.d.authentication.salt))+$h.d.authentication.challenge) }
Snd ('{"op":1,"d":{"rpcVersion":1,"authentication":"'+$auth+'","eventSubscriptions":0}}')
$null=Rcv
$body = '{"op":6,"d":{"requestType":"'+$Req+'","requestId":"x",' + $Json.TrimStart('{').TrimEnd('}') + '}}'
Snd $body
while($true){ $m=Rcv; if($m.op -eq 7){ $m | ConvertTo-Json -Depth 12; break } }
$ws.CloseAsync('NormalClosure','',[Threading.CancellationToken]::None).Wait(2000)|Out-Null
