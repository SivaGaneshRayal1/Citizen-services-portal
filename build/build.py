import json, sqlite3, sys, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).parent))
from content import SEED, M
import content2  # adds tricky questions, cheat sheets and new modules

# keep the question ids used by the first version so saved ticks stay on the same questions
REMAP = {'sq4':'sq8','sq5':'sq4','sq6':'sq5','sq7':'sq6',
 'jq1':'jq7','jq5':'jq8','jq6':'jq5','jq7':'jq1','jq8':'jq6',
 'cq3':'cq6','cq4':'cq3','cq5':'cq4','cq6':'cq5',
 'wq2':'wq7','wq3':'wq4','wq4':'wq5','wq5':'wq2','wq6':'wq3','wq7':'wq6',
 'tq1':'tq2','tq2':'tq4','tq3':'tq5','tq4':'tq1','tq5':'tq3',
 'nq3':'nq5','nq4':'nq3','nq5':'nq4',
 'pq1':'pq5','pq2':'pq3','pq3':'pq10','pq4':'pq1','pq5':'pq2','pq6':'pq4','pq7':'pq6','pq8':'pq7','pq9':'pq8','pq10':'pq9'}

def run(sql):
    con = sqlite3.connect(':memory:', isolation_level=None)
    con.executescript(SEED)
    last = None
    buf = ''
    for line in sql.split('\n'):
        buf += line + '\n'
        if sqlite3.complete_statement(buf):
            try:
                cur = con.execute(buf)
            except Exception as e:
                return {'e': str(e)}
            if cur.description:
                last = {'c': [d[0] for d in cur.description], 'r': cur.fetchall()}
            buf = ''
    return last

R, problems, ids = {}, [], set()
for m in M:
    for l in m['l']:
        assert l['id'] not in ids; ids.add(l['id'])
        if l['run']:
            res = run(l['q'])
            if res is None or ('e' in res and l['id'] != 'd2'):
                problems.append((l['id'], res))
            R[l['id']] = res
    for q in m['q']:
        q['id'] = REMAP.get(q['id'], q['id'])
        assert q['id'] not in ids, q['id']; ids.add(q['id'])
        if q['chk'] or (q['d'] != 'C' and not q['lc']):
            res = run(q['ans'])
            if res is None or 'e' in res:
                if q['chk']: problems.append((q['id'], res))
            else:
                R['a_' + q['id']] = res

for m in M:
    for k in m.get('k', []):
        assert k['id'] not in ids, k['id']; ids.add(k['id'])
        if k['sql']:
            res = run(k['sql'])
            if res is None: problems.append((k['id'], res))
            R['k_' + k['id']] = res
for t in ['employees','departments','customers','orders','order_items','products','logins']:
    R['t_'+t]=run('SELECT * FROM '+t+';')
for p in problems: print('PROBLEM', p)
data = json.dumps({'M': M, 'R': R, 'SEED': SEED}, ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c')
root = pathlib.Path(__file__).parent.parent
tpl = (pathlib.Path(__file__).parent / 'template.html').read_text(encoding='utf-8')
(root / 'sql-roadmap.html').write_text(tpl.replace('/*DATA*/null', data), encoding='utf-8')
print('lessons', sum(len(m['l']) for m in M), 'questions', sum(len(m['q']) for m in M), 'results', len(R))
