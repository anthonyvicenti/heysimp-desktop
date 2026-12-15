import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32, deflateRawSync, deflateSync } from 'node:zlib';
import { CARD_LIMITS, exportCard, MAX_CARD_BYTES, readCard } from '../src/main/characterCards.ts';

const json = (value: unknown) => Buffer.from(JSON.stringify(value));
const v1 = {
  name: 'Sora', description: 'A travelling gardener.', personality: 'Kind 🌼', scenario: 'Morning in Kyoto.',
  first_mes: 'Hi {{user}}!', mes_example: '<START>\n{{char}}: Tea?',
};
const v2 = { spec: 'chara_card_v2', spec_version: '2.0', data: { ...v1, alternate_greetings: ['Hello!', 'Come in.'] } };
const v3 = { spec: 'chara_card_v3', spec_version: '3.0', data: { ...v2.data, name: '海', assets: [{ uri: 'ccdefault:' }] } };

function chunk(type: string, data: Buffer) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(type, 4);
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}
function png(...text: Buffer[]) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), ...text,
    chunk('IDAT', deflateSync(Buffer.from([0, 0]))), chunk('IEND', Buffer.alloc(0)),
  ]);
}
function metadata(key: string, doc: object) {
  return chunk('tEXt', Buffer.from(key + '\0' + json(doc).toString('base64')));
}

// Small archives generated in memory. Data descriptors are common in streamed ZIPs.
function archive(entries: { name: string; content: Buffer; compress?: boolean; descriptor?: boolean }[]) {
  const files: Buffer[] = [];
  const index: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const data = entry.compress ? deflateRawSync(entry.content) : entry.content;
    const sizes = Buffer.alloc(12);
    sizes.writeUInt32LE(crc32(entry.content), 0);
    sizes.writeUInt32LE(data.length, 4);
    sizes.writeUInt32LE(entry.content.length, 8);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(entry.descriptor ? 8 : 0, 6);
    local.writeUInt16LE(entry.compress ? 8 : 0, 8);
    if (!entry.descriptor) sizes.copy(local, 14);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4, 30);
    sizes.copy(central, 16);
    central.writeUInt32LE(offset, 42);
    index.push(central, name);
    const part = Buffer.concat([local, name, data, entry.descriptor ? sizes : Buffer.alloc(0)]);
    files.push(part);
    offset += part.length;
  }
  const directory = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, directory, end]);
}

test('V1 and Pygmalion aliases map to the same editable text, including Unicode and dialogue markers', () => {
  const { data, format } = readCard(json(v1), '.JSON');
  assert.match(format, /V1/);
  assert.deepEqual(data, {
    name: v1.name, description: v1.description, personality: v1.personality, scenario: v1.scenario,
    firstMessage: v1.first_mes, examples: v1.mes_example, alternateGreetings: [],
  });
  const legacy = readCard(json({
    char_name: v1.name, char_description: v1.description, char_persona: v1.personality,
    world_scenario: v1.scenario, char_greeting: v1.first_mes, example_dialogue: v1.mes_example,
  }), 'json');
  assert.match(legacy.format, /Pygmalion/);
  assert.deepEqual(legacy.data, data);
});

test('V2 import and fresh export omit original instructions, scripts, lorebooks, assets and private metadata', () => {
  const marked = 'EXCLUDED-CONTENT';
  const result = readCard(json({
    ...v2, name: marked,
    data: {
      ...v2.data, system_prompt: marked, post_history_instructions: marked, creator_notes: marked, tags: [marked],
      character_book: { entries: [{ content: marked }] }, extensions: { scripts: [marked] }, avatar: marked,
      description: '<p>A gardener.</p><style>' + marked + '</style><script>' + marked + '</script>',
      first_mes: '{{setvar::' + marked + '}}Hi, {{user}}!',
    },
  }), '.json');
  assert.equal(result.data.name, v1.name);
  assert.equal(result.data.description, 'A gardener.');
  assert.equal(result.data.firstMessage, 'Hi, {{user}}!');
  for (const kind of [/instruction/i, /lorebook/i, /scripts/i, /artwork/i, /metadata/i]) {
    assert.match(result.warnings.join(' '), kind);
  }
  assert.equal(JSON.stringify(result).includes(marked), false);
  const draft = { ...result.data, privateHistory: marked, system_prompt: marked };
  const exported = exportCard(draft);
  assert.equal(exported.includes(marked), false);
  const card = JSON.parse(exported);
  assert.equal(card.spec, 'chara_card_v2');
  assert.equal(card.spec_version, '2.0');
  assert.equal(card.data.system_prompt, '');
  assert.equal(card.data.post_history_instructions, '');
  assert.deepEqual(card.data.extensions, {});
  assert.deepEqual(card.data.alternate_greetings, v2.data.alternate_greetings);
  const again = readCard(Buffer.from(exported), '.json');
  assert.deepEqual(again.data, result.data);
  assert.deepEqual(again.warnings, []);
});

test('PNG prefers ccv3 in either order, ignores art, and warns before falling back to a valid chara card', () => {
  const old = metadata('chara', v2);
  const current = metadata('ccv3', v3);
  for (const image of [png(old, current), png(current, old)]) {
    const parsed = readCard(image, '.png');
    assert.match(parsed.format, /PNG.*V3/);
    assert.equal(parsed.data.name, v3.data.name);
    assert.match(parsed.warnings.join(' '), /Artwork/);
  }
  const damaged = Buffer.from(current);
  damaged.writeUInt32BE(0, damaged.length - 4);
  for (const bad of [damaged, chunk('tEXt', Buffer.from('ccv3\0broken')), metadata('ccv3', { spec: 'chara_card_v3' })]) {
    const fallback = readCard(png(old, bad), '.png');
    assert.deepEqual(fallback.data, readCard(json(v2), '.json').data);
    assert.match(fallback.warnings.join(' '), /ccv3.*chara/);
  }
});

test('PNG accepts compressed and international card text without inflating unrelated chunks', () => {
  const payload = json(v3);
  const compressed = deflateSync(Buffer.from(payload.toString('base64')));
  for (const packet of [
    chunk('zTXt', Buffer.concat([Buffer.from('ccv3\0\0'), compressed])),
    chunk('iTXt', Buffer.concat([Buffer.from('ccv3\0\x01\0en\0\0'), compressed])),
    chunk('iTXt', Buffer.concat([Buffer.from('ccv3\0\0\0\0\0'), payload])),
  ]) {
    const image = png(chunk('zTXt', Buffer.from('other\0\0invalid-zlib')), packet);
    assert.deepEqual(readCard(image, '.png').data, readCard(payload, '.json').data);
  }
});

test('CHARX uses only the root card.json from stored and deflated ZIP archives', () => {
  for (const compress of [true, false]) {
    const bytes = archive([
      { name: 'assets/card.json', content: json(v2) },
      { name: 'card.json', content: json(v3), compress, descriptor: compress },
      { name: 'assets/picture.png', content: Buffer.from('ignored') },
    ]);
    const card = readCard(bytes, '.charx');
    assert.match(card.format, /CHARX.*V3/);
    assert.deepEqual(card.data, readCard(json(v3), '.json').data);
    assert.match(card.warnings.join(' '), /attached files/);
  }
});

test('plain text accepts BOMs, optional name headers, multiline personality and longer descriptions', () => {
  const plain = readCard(Buffer.from('\ufeffFriendly\r\nTalks quietly.'), '.txt');
  assert.equal(plain.data.personality, 'Friendly\nTalks quietly.');
  assert.ok(plain.warnings.length);
  const named = readCard(Buffer.from('\ufeffName: Kai\r\nA friend.', 'utf16le'), '.txt');
  assert.equal(named.data.name, 'Kai');
  assert.equal(named.data.personality, 'A friend.');
  const long = 'y'.repeat(CARD_LIMITS.personality + 1);
  assert.equal(readCard(Buffer.from(long), '.txt').data.description, long);
});

test('truncation identifies affected fields without cutting emoji in half, and export rejects excess input', () => {
  const greeting = 'x'.repeat(CARD_LIMITS.firstMessage - 1) + '🌼';
  const limited = readCard(json({
    ...v1, name: 's'.repeat(49), first_mes: greeting,
    alternate_greetings: Array.from({ length: 17 }, () => greeting),
  }), '.json');
  assert.equal(limited.data.name.length, CARD_LIMITS.name);
  assert.equal(limited.data.firstMessage, greeting.slice(0, -2));
  assert.equal(limited.data.alternateGreetings.length, CARD_LIMITS.alternateGreetings);
  assert.match(limited.warnings.join(' '), /Name.*shortened/);
  assert.match(limited.warnings.join(' '), /First message.*shortened/);
  assert.match(limited.warnings.join(' '), /first 16/);
  assert.throws(() => exportCard({ ...limited.data, firstMessage: greeting }));
});

test('malformed files, duplicate cards and oversized compressed payloads fail without returning file contents', () => {
  const entry = { name: 'card.json', content: json(v3) };
  const zip = archive([entry]);
  const badCrc = Buffer.from(zip);
  badCrc[39] = 0;
  const huge = Buffer.alloc(3 * 1024 * 1024 + 1, 65);
  const packed = archive([{ name: 'card.json', content: huge, compress: true, descriptor: true }]);
  // Even a false, small directory size must constrain the inflater.
  packed.writeUInt32LE(64, packed.readUInt32LE(packed.length - 6) + 24);
  const badPng = png(metadata('chara', v2));
  badPng.writeUInt32BE(0xfffffff0, 33);
  const files: [Buffer, string][] = [
    [Buffer.alloc(0), '.txt'], [Buffer.alloc(MAX_CARD_BYTES + 1), '.png'],
    [Buffer.from('{"private-data"'), '.json'], [Buffer.from([0xff]), '.txt'],
    [json({ name: 'Missing content', script: 'private-data' }), '.json'], [json(v1), '.exe'],
    [png(), '.png'], [badPng, '.png'], [png(metadata('chara', v1), metadata('chara', v2)), '.png'],
    [png(chunk('zTXt', Buffer.concat([Buffer.from('ccv3\0\0'), deflateSync(huge)]))), '.png'],
    [zip.subarray(0, -3), '.charx'], [badCrc, '.charx'], [packed, '.charx'],
    [archive([{ ...entry, name: '../card.json' }]), '.charx'], [archive([entry, entry]), '.charx'],
  ];
  for (const [file, extension] of files) {
    assert.throws(() => readCard(file, extension), error => error instanceof Error && !error.message.includes('private-data'));
  }
});
