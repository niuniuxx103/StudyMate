/**
 * 内存压测用的“假播放器”窗口。
 *
 * driver 的窗口探测只认进程路径含 bilibili 的窗口，因此本应用要用
 * node_modules/electron/dist/bilibili-memtest.exe（electron.exe 的硬链接）启动：
 *   node_modules\electron\dist\bilibili-memtest.exe tools\mem\fake-player
 *
 * 窗口尺寸按 measureLayout 的 16:9 约束：1504×900，顶部 54px 假标题栏，下面 1504×846。
 * 画面按真实播放器布局画：底部有 “已播 / 总时长” 读数（给控制栏 OCR）、字幕带、每 20s 换页。
 */
const { app, BrowserWindow } = require('electron');

app.commandLine.appendSwitch('disable-renderer-backgrounding');

let win = null;

function create() {
  win = new BrowserWindow({
    width: 1504,
    height: 900,
    frame: false,
    show: false,
    backgroundColor: '#0f1419',
    title: '哔哩哔哩 - 内存压测课程 1080P',
    webPreferences: { nodeIntegration: false, contextIsolation: true, backgroundThrottling: false }
  });
  win.setTitle('哔哩哔哩 - 内存压测课程 1080P');
  win.loadFile('index.html');
  win.once('ready-to-show', () => {
    win.show();
    win.focus();
  });
  // 持续抢前台：避免工作台窗口把 driver 的选窗权重抢走
  setInterval(() => {
    if (win && !win.isDestroyed()) {
      if (!win.isFocused()) win.focus();
    }
  }, 1000);
}

app.whenReady().then(create);
app.on('window-all-closed', () => app.quit());
