import time
import urllib.request
import json
from pathlib import Path

lines = Path('.env').read_text().splitlines()
d = dict(l.split('=', 1) for l in lines if '=' in l and not l.startswith('#'))
key = d.get('GROQ_API_KEY')

t0 = time.time()
req = urllib.request.Request(
    'https://api.groq.com/openai/v1/chat/completions',
    headers={'Authorization': f'Bearer {key}', 'Content-Type': 'application/json'},
    data=json.dumps({
        'model': 'llama-3.1-8b-instant',
        'messages': [{'role': 'user', 'content': 'Return JSON only: {"status": "ok"}'}],
        'max_tokens': 30,
        'temperature': 0,
        'response_format': {'type': 'json_object'}
    }).encode('utf-8')
)
res = urllib.request.urlopen(req, timeout=10)
out = json.loads(res.read())
print(f"Success in {round(time.time() - t0, 3)} sec! Output: {out['choices'][0]['message']['content']}")
