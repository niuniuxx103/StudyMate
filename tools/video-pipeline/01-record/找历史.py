# -*- coding: utf-8 -*-
import os, shutil, sqlite3, sys

src = r'C:\Users\hp\AppData\Local\Microsoft\Edge\User Data\Default\History'
tmp = os.path.join(os.environ['TEMP'], 'hist_copy.db')
shutil.copy2(src, tmp)
c = sqlite3.connect(tmp)
rows = c.execute(
    "select url, title from urls where url like '%bilibili%' order by last_visit_time desc limit 20"
).fetchall()
for u, t in rows:
    print((t or '')[:44], '|', u[:100])