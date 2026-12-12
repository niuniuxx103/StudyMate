/**
 * 隐藏窗口：采集系统回环音频，切 10 s 分片交给主进程转写。
 * 不渲染 UI，不输出声音（Gain=0）。
 */
const SAMPLE_RATE = 16000;
const CHUNK_FRAMES = SAMPLE_RATE * 10;
const MIN_FLUSH_FRAMES = 4000;

interface AsrApi {
  onAsrCtrl: (cb: (payload: { action: 'start' | 'stop' | 'flush' }) => void) => () => void;
  asrReady: (payload: { ok: boolean; message?: string }) => void;
  asrStopped: () => void;
  asrPcm: (pcm: ArrayBuffer, frames: number) => void;
}

const api = (window as unknown as { cc: AsrApi }).cc;

let stream: MediaStream | null = null;
let ctx: AudioContext | null = null;
let sourceNode: MediaStreamAudioSourceNode | null = null;
let processor: ScriptProcessorNode | null = null;
let gain: GainNode | null = null;
let buffer = new Float32Array(CHUNK_FRAMES);
let offset = 0;
let running = false;

function emitChunk() {
  if (offset <= 0) return;
  const pcm = new Int16Array(offset);
  for (let i = 0; i < offset; i++) {
    const v = Math.max(-1, Math.min(1, buffer[i]));
    pcm[i] = v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff);
  }
  api.asrPcm(pcm.buffer, pcm.length);
  offset = 0;
}

function flush(minFrames = MIN_FLUSH_FRAMES) {
  if (offset >= minFrames) emitChunk();
}

async function start() {
  if (running) return;
  try {
    // 回环音频走 getDisplayMedia；video 轨道必须保留（停掉会终止整条采集），但完全不用画面。
    // 不约束时 Chromium 会按屏幕分辨率持续产帧，白占渲染/显存；压到 160×90@1fps 只留轨道。
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: 1, width: { max: 160 }, height: { max: 90 } },
      audio: true
    });
    if (!stream.getAudioTracks().length) throw new Error('未获取到系统回环音频轨道');
    ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
    sourceNode = ctx.createMediaStreamSource(stream);
    processor = ctx.createScriptProcessor(4096, 1, 1);
    gain = ctx.createGain();
    gain.gain.value = 0;
    processor.onaudioprocess = (event) => {
      const input = event.inputBuffer.getChannelData(0);
      for (let i = 0; i < input.length; i++) {
        buffer[offset++] = input[i];
        if (offset >= CHUNK_FRAMES) emitChunk();
      }
    };
    // 必须连到 destination 才会持续拉流；Gain=0 保证不产生回声
    sourceNode.connect(processor);
    processor.connect(gain);
    gain.connect(ctx.destination);
    if (ctx.state === 'suspended') await ctx.resume();
    running = true;
    api.asrReady({ ok: true });
  } catch (err) {
    await stopInternal(false);
    api.asrReady({ ok: false, message: String((err as Error)?.message || err) });
  }
}

async function stopInternal(notify = true) {
  running = false;
  try {
    flush();
  } catch {
    /* 采集已断开时忽略 */
  }
  offset = 0;
  try {
    processor?.disconnect();
    sourceNode?.disconnect();
    gain?.disconnect();
  } catch {
    /* 节点可能已断开 */
  }
  processor = null;
  sourceNode = null;
  gain = null;
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  try {
    await ctx?.close();
  } catch {
    /* 忽略关闭异常 */
  }
  ctx = null;
  if (notify) api.asrStopped();
}

api.onAsrCtrl((payload) => {
  if (payload?.action === 'start') void start();
  else if (payload?.action === 'flush') flush();
  else if (payload?.action === 'stop') void stopInternal(true);
});

// 显式标记为模块：避免与 capture.ts 的顶层变量/函数在全局脚本作用域里重名
export {};
