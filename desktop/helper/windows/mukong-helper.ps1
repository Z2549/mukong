# 幕控 Windows 原生按键辅助脚本（由 Electron 主进程以隐藏窗口的常驻进程启动）
# 通过标准输入输出交换 ASCII 文本命令，避免编码问题。
#   FRONTMOST            -> 返回前台进程 exe 名称（小写）
#   MEDIA <play|next|prev> [count]
#   KEY <vk十进制> <flags> [count]   flags: 1=Shift 2=Ctrl 4=Alt 8=Extended

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class MukongNative
{
    [DllImport("user32.dll")]
    public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool QueryFullProcessImageName(IntPtr hProcess, uint dwFlags, StringBuilder lpExeName, ref uint lpdwSize);

    [DllImport("kernel32.dll")]
    public static extern bool CloseHandle(IntPtr hObject);

    public static void SendKey(byte vk, byte[] mods, bool extended, int count)
    {
        for (int i = 0; i < count; i++)
        {
            foreach (byte m in mods) keybd_event(m, 0, 0, UIntPtr.Zero);
            uint flags = extended ? 1u : 0u;
            keybd_event(vk, 0, flags, UIntPtr.Zero);
            System.Threading.Thread.Sleep(18);
            keybd_event(vk, 0, flags | 2u, UIntPtr.Zero);
            for (int j = mods.Length - 1; j >= 0; j--) keybd_event(mods[j], 0, 2u, UIntPtr.Zero);
            System.Threading.Thread.Sleep(34);
        }
    }

    public static string Frontmost()
    {
        try
        {
            IntPtr h = GetForegroundWindow();
            if (h == IntPtr.Zero) return "unknown";
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            if (pid == 0) return "unknown";
            IntPtr p = OpenProcess(0x1000, false, pid);
            if (p == IntPtr.Zero) return "unknown";
            StringBuilder sb = new StringBuilder(1024);
            uint size = 1024;
            bool ok = QueryFullProcessImageName(p, 0, sb, ref size);
            CloseHandle(p);
            if (!ok) return "unknown";
            string path = sb.ToString();
            int idx = path.LastIndexOf('\\');
            return (idx >= 0 ? path.Substring(idx + 1) : path).ToLowerInvariant();
        }
        catch
        {
            return "unknown";
        }
    }
}
"@

[Console]::Out.WriteLine("READY")
[Console]::Out.Flush()

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $line = $line.Trim()
    if ($line.Length -eq 0) { continue }
    $parts = $line -split '\s+'
    $cmd = $parts[0].ToUpperInvariant()
    try {
        if ($cmd -eq 'FRONTMOST') {
            [Console]::Out.WriteLine([MukongNative]::Frontmost())
        }
        elseif ($cmd -eq 'MEDIA') {
            $map = @{ 'play' = 0xB3; 'next' = 0xB0; 'prev' = 0xB1 }
            $count = 1
            if ($parts.Length -ge 3) { $count = [int]$parts[2] }
            $vk = [byte]$map[$parts[1].ToLowerInvariant()]
            for ($i = 0; $i -lt $count; $i++) {
                [MukongNative]::SendKey($vk, [byte[]]@(), $true, 1)
            }
            [Console]::Out.WriteLine('OK')
        }
        elseif ($cmd -eq 'KEY') {
            $vk = [byte][int]$parts[1]
            $flags = 0
            if ($parts.Length -ge 3) { $flags = [int]$parts[2] }
            $count = 1
            if ($parts.Length -ge 4) { $count = [int]$parts[3] }
            $mods = New-Object System.Collections.Generic.List[byte]
            if (($flags -band 1) -ne 0) { $mods.Add([byte]0x10) }
            if (($flags -band 2) -ne 0) { $mods.Add([byte]0x11) }
            if (($flags -band 4) -ne 0) { $mods.Add([byte]0x12) }
            $ext = (($flags -band 8) -ne 0)
            [MukongNative]::SendKey($vk, $mods.ToArray(), $ext, $count)
            [Console]::Out.WriteLine('OK')
        }
        else {
            [Console]::Out.WriteLine('ERR unknown_command')
        }
    }
    catch {
        [Console]::Out.WriteLine('ERR ' + $_.Exception.Message.Replace("`r", ' ').Replace("`n", ' '))
    }
    [Console]::Out.Flush()
}
