import json, os
OUT = r'D:\伴学\release\video\out'
cfg = json.load(open(os.path.join(OUT, 'shots5.json'), encoding='utf-8'))
new1 = {
    "id": "01b-bub", "kind": "clip", "src": "bub", "in": 0.6,
    "crop": "1320:825:1240:330", "pad": 1.6, "vo": "01b-bub.wav", "label": "悬浮窗",
    "text": "看课的时候它不占窗口，把这一节的要点摊在你屏幕边上：课件几页、字幕几段、最近记下的三条，随手就能翻。"
}
new2 = {
    "id": "01c-desk", "kind": "clip", "src": "desk", "in": 41.0,
    "crop": "2260:1315:300:110", "pad": 2.2, "vo": "01c-desk.wav", "label": "看课时",
    "text": "不用切窗口，也不用复制粘贴。它就坐在你界面旁边，你开口它才说话。"
}
new3 = {
    "id": "18a-site", "kind": "full", "src": "site", "in": 0.0, "pad": 2.2,
    "vo": "18a-site.wav", "label": "展示站",
    "text": "应用之外还有一个展示站，一个页面就把它讲清楚：怎么读屏、怎么交接、怎么答得回原片。"
}
shots = []
for s in cfg['shots']:
    shots.append(s)
    if s['id'] == '01-poster':
        shots += [new1, new2]
    if s['id'] == '18-settings':
        shots.append(new3)
cfg['shots'] = shots
json.dump(cfg, open(os.path.join(OUT, 'shots6.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print(len(shots))
