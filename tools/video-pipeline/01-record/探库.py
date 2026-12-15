# -*- coding: utf-8 -*-
import sqlite3, json
db = r'C:\Users\hp\AppData\Local\CourseCompanion\data\cc.db'
c = sqlite3.connect(db)
tabs = [r[0] for r in c.execute("select name from sqlite_master where type='table'")]
print('tables:', tabs)
for t in tabs:
    if any(k in t.lower() for k in ('course', 'video', 'session', 'page')):
        cols = [r[1] for r in c.execute(f'PRAGMA table_info({t})')]
        print(f'\n== {t} cols={cols}')
        try:
            rows = c.execute(f'select * from {t} order by rowid desc limit 4').fetchall()
            for r in rows:
                d = dict(zip(cols, r))
                print({k: (str(v)[:90] if v is not None else None) for k, v in d.items()})
        except Exception as e:
            print('ERR', e)