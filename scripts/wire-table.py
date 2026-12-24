"""Project externally supplied observations onto the emulator's wire types."""
import json
import sys
from pathlib import Path

source = Path(sys.argv[1])
messages = {}
for message in json.loads((source / 'proto_schema_raw.json').read_text()):
    fields = []
    for field in message['fields']:
        wire = field.get('type') or 'bytes'
        if wire == 'double' and (field.get('kind') or 0) & 0x100:
            wire = 'float'
        tag = field['tag']
        fields.append([tag, field.get('name') or f'field_{tag}', wire, bool(field.get('repeated'))])
    messages[message['class']] = fields
enums = json.loads((source / 'proto_enums.json').read_text())
print(json.dumps(dict(messages=messages, enums=enums), sort_keys=True, indent=1))
