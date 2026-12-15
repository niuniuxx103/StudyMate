. 'D:\伴学\tools\video-pipeline\01-record\ctx.ps1'
$rows = @()
[CX]::EnumWindows({
    param($h, $l)
    $script:rows += ,@($h, [CX]::Text($h), [CX]::Area($h), [CX]::IsWindowVisible($h), [CX]::Pid($h))
    return $true
}, [IntPtr]::Zero) | Out-Null
$rows | Where-Object { $_[3] -and $_[1] -ne '' } |
    ForEach-Object {
        $r = [CX+R]::new(); [void][CX]::GetWindowRect($_[0], [ref]$r)
        [pscustomobject]@{
            h = $_[0]; title = $_[1].Substring(0, [Math]::Min(46, $_[1].Length))
            pid = $_[4]; x = $r.L; y = $r.T; w = $r.Ri - $r.L; hh = $r.B - $r.T
        }
    } | Where-Object { $_.x -lt 2560 -and $_.y -lt 1600 } | Sort-Object -Property y, x | Format-Table -AutoSize