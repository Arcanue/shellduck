/**
 * The two helper programs the built-in sinks start, as source text: no file ships beside the bundle.
 *
 * - **macOS**: a JavaScript for Automation script run by `osascript` (part of every macOS). It keeps
 *   one process alive, takes clips and commands on stdin and plays them with AVAudioPlayer, which
 *   mixes any number of players itself. Wire protocol: units/sinks.ts (`helperHeader`): a 64-byte
 *   ASCII header `op id a b c length`, then `length` bytes.
 *     L id · · · n   + n bytes: a WAV clip
 *     F id · · · n   + n bytes: the path of a WAV file (a music loop, streamed from disk)
 *     P id vol pan   play once (vol in thousandths; pan in thousandths, offset by 1000)
 *     M id vol fade  loop as the music, crossfading over `fade` ms ("-" stops the music)
 *     V -  vol fade  move the music volume
 *     S              stop every one-shot
 *   It exits when stdin ends, so it can never outlive the hub.
 *   What the silent probes on macOS 26 showed and the script relies on: a player that has finished
 *   does not play again (a fresh one per trigger); a player that was prepared ahead starts in 2 to
 *   4 ms instead of 15 to 25, so one is kept ready for every clip that has been played once.
 * - **Windows**: a PowerShell script that compiles a few lines of C# (P/Invoke on winmm's waveOut) and
 *   plays raw 16-bit PCM from stdin. It prints `ready` on stderr once the device is open, and blocks
 *   on stdin when four 20 ms buffers are queued, so it cannot run far ahead either.
 *   NOT YET RUN ON A REAL WINDOWS MACHINE: see the owner checks of the audio unit.
 */

/** The macOS clip helper (JXA). Run as `osascript -l JavaScript -e <this>`. */
export const JXA_HELPER = String.raw`
ObjC.import('Foundation');
ObjC.import('AVFoundation');
function main() {
  var inp = $.NSFileHandle.fileHandleWithStandardInput;
  var out = $.NSFileHandle.fileHandleWithStandardOutput;
  var say = function (s) { try { out.writeData($(s + '\n').dataUsingEncoding($.NSUTF8StringEncoding)); } catch (e) {} };
  var clips = {};
  var live = [];
  var music = null;
  var dying = [];
  var now = function () { return $.NSDate.date.timeIntervalSince1970; };
  var make = function (clip) {
    var p = clip.url ? $.AVAudioPlayer.alloc.initWithContentsOfURLError(clip.url, null) : $.AVAudioPlayer.alloc.initWithDataError(clip.data, null);
    if (!p || p.isNil()) return null;
    p.prepareToPlay;
    return p;
  };
  var sweep = function () {
    live = live.filter(function (x) { return x.playing; });
    var t = now();
    dying = dying.filter(function (d) { if (d.until > t) return true; d.player.stop; return false; });
  };
  say('ready');
  for (;;) {
    var head = inp.readDataOfLength(64);
    if (head.length < 64) break;
    var p = $.NSString.alloc.initWithDataEncoding(head, $.NSASCIIStringEncoding).js.trim().split(' ');
    var op = p[0], id = p[1], a = +p[2], b = +p[3], n = +p[5];
    var body = null;
    if (n > 0) { body = inp.readDataOfLength(n); if (body.length < n) break; }
    try {
      if (op === 'L') clips[id] = { data: body, pool: [] };
      else if (op === 'F') clips[id] = { url: $.NSURL.fileURLWithPath($.NSString.alloc.initWithDataEncoding(body, $.NSUTF8StringEncoding)), pool: [] };
      else if (op === 'P') {
        var c = clips[id];
        if (!c) continue;
        var x = c.pool.pop() || make(c);
        if (!x) continue;
        x.volume = a / 1000;
        x.pan = b / 1000 - 1;
        x.play;
        sweep();
        if (live.length >= 16) { live[0].stop; live.shift(); }
        live.push(x);
        if (c.pool.length < 1) { var y = make(c); if (y) c.pool.push(y); }
      } else if (op === 'M') {
        var fade = b / 1000;
        if (music) { music.setVolumeFadeDuration(0, fade); dying.push({ player: music, until: now() + fade + 0.05 }); music = null; }
        if (id !== '-') {
          var mc = clips[id];
          var m = mc ? make(mc) : null;
          if (m) {
            m.numberOfLoops = -1;
            if (dying.length > 0) { m.volume = 0; m.play; m.setVolumeFadeDuration(a / 1000, fade); }
            else { m.volume = a / 1000; m.play; }
            music = m;
          }
        }
        sweep();
      } else if (op === 'V') { if (music) music.setVolumeFadeDuration(a / 1000, b / 1000); sweep(); }
      else if (op === 'S') { live.forEach(function (x) { x.stop; }); live = []; sweep(); }
    } catch (e) { say('error ' + op + ' ' + id + ' ' + e); }
  }
  live.forEach(function (x) { x.stop; });
  dying.forEach(function (d) { d.player.stop; });
  if (music) music.stop;
}
main();
`;

/** The Windows PCM player: PowerShell text (run with `-EncodedCommand`, see `encodePowerShell`). */
export const PWSH_HELPER = String.raw`
$ErrorActionPreference = 'Stop'
$src = @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
public static class SudocadeWave {
  [StructLayout(LayoutKind.Sequential)] struct WAVEFORMATEX { public ushort wFormatTag; public ushort nChannels; public uint nSamplesPerSec; public uint nAvgBytesPerSec; public ushort nBlockAlign; public ushort wBitsPerSample; public ushort cbSize; }
  [StructLayout(LayoutKind.Sequential)] struct WAVEHDR { public IntPtr lpData; public uint dwBufferLength; public uint dwBytesRecorded; public IntPtr dwUser; public uint dwFlags; public uint dwLoops; public IntPtr lpNext; public IntPtr reserved; }
  [DllImport("winmm.dll")] static extern int waveOutOpen(out IntPtr h, uint device, ref WAVEFORMATEX format, IntPtr callback, IntPtr instance, uint flags);
  [DllImport("winmm.dll")] static extern int waveOutPrepareHeader(IntPtr h, IntPtr header, int size);
  [DllImport("winmm.dll")] static extern int waveOutUnprepareHeader(IntPtr h, IntPtr header, int size);
  [DllImport("winmm.dll")] static extern int waveOutWrite(IntPtr h, IntPtr header, int size);
  [DllImport("winmm.dll")] static extern int waveOutReset(IntPtr h);
  [DllImport("winmm.dll")] static extern int waveOutClose(IntPtr h);
  public static int Run(int rate, int channels, int chunkMs, int buffers) {
    WAVEFORMATEX f = new WAVEFORMATEX();
    f.wFormatTag = 1; f.nChannels = (ushort)channels; f.nSamplesPerSec = (uint)rate; f.wBitsPerSample = 16;
    f.nBlockAlign = (ushort)(channels * 2); f.nAvgBytesPerSec = (uint)(rate * channels * 2); f.cbSize = 0;
    IntPtr h;
    if (waveOutOpen(out h, 0xFFFFFFFF, ref f, IntPtr.Zero, IntPtr.Zero, 0) != 0) { Console.Error.WriteLine("error: no output device"); return 2; }
    int bytes = rate * channels * 2 * chunkMs / 1000;
    int hs = Marshal.SizeOf(typeof(WAVEHDR));
    IntPtr[] hdr = new IntPtr[buffers]; IntPtr[] mem = new IntPtr[buffers]; bool[] used = new bool[buffers];
    for (int i = 0; i < buffers; i++) { hdr[i] = Marshal.AllocHGlobal(hs); mem[i] = Marshal.AllocHGlobal(bytes); }
    Stream input = Console.OpenStandardInput();
    byte[] buf = new byte[bytes];
    Console.Error.WriteLine("ready");
    bool more = true;
    while (more) {
      int got = 0;
      while (got < bytes) { int r = input.Read(buf, got, bytes - got); if (r <= 0) { more = false; break; } got += r; }
      if (got == 0) break;
      for (int i = got; i < bytes; i++) buf[i] = 0;
      int slot = -1;
      while (slot < 0) {
        for (int i = 0; i < buffers; i++) {
          if (!used[i]) { slot = i; break; }
          WAVEHDR done = (WAVEHDR)Marshal.PtrToStructure(hdr[i], typeof(WAVEHDR));
          if ((done.dwFlags & 1) != 0) { waveOutUnprepareHeader(h, hdr[i], hs); used[i] = false; slot = i; break; }
        }
        if (slot < 0) Thread.Sleep(2);
      }
      Marshal.Copy(buf, 0, mem[slot], bytes);
      WAVEHDR w = new WAVEHDR();
      w.lpData = mem[slot]; w.dwBufferLength = (uint)bytes;
      Marshal.StructureToPtr(w, hdr[slot], false);
      waveOutPrepareHeader(h, hdr[slot], hs);
      waveOutWrite(h, hdr[slot], hs);
      used[slot] = true;
    }
    Thread.Sleep(chunkMs * buffers);
    waveOutReset(h);
    waveOutClose(h);
    return 0;
  }
}
'@
Add-Type -TypeDefinition $src
exit [SudocadeWave]::Run(48000, 2, 20, 4)
`;

/** `text` as PowerShell's `-EncodedCommand` wants it: base64 of UTF-16LE. */
export function encodePowerShell(text: string): string {
  return Buffer.from(text, 'utf16le').toString('base64');
}
