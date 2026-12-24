"use strict";
// Tar archives of any shape, for the tests of what reads them.
//
// tar(entries): each {name, type, data, mode, link, pax, gnu, base256, size}. `pax`
// puts a PAX header of those records before the entry, `gnu` a GNU long name,
// `base256` the size in binary, and `size` is what the header says instead.

function header({name, type = "0", mode, size, link = "", base256 = false}) {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100);
  h.write((mode ?? (type === "5" ? 0o755 : 0o644)).toString(8).padStart(7, "0") + "\0", 100);
  h.write("0000000\0", 108);
  h.write("0000000\0", 116);
  if (base256) {
    h[124] = 0x80;
    h.writeUInt32BE(size, 132);
  } else {
    h.write(size.toString(8).padStart(11, "0") + "\0", 124);
  }
  h.write("00000000000\0", 136);
  h.write(type, 156);
  h.write(link, 157, 100);
  h.write("ustar\0" + "00", 257);
  return refit(h);
}

// Gives a header, the first block of `blocks`, the checksum of its bytes.
function refit(blocks) {
  blocks.write("        ", 148);
  let sum = 0;
  for (const b of blocks.subarray(0, 512)) sum += b;
  blocks.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return blocks;
}

const padded = (data) => [data, Buffer.alloc((512 - (data.length % 512)) % 512)];

// `<length> <key>=<value>\n`, whose length counts itself.
function record(key, value) {
  const rest = ` ${key}=${value}\n`;
  let length = Buffer.byteLength(rest);
  while (Buffer.byteLength(String(length) + rest) !== length) length = Buffer.byteLength(String(length) + rest);
  return length + rest;
}

function tar(entries) {
  const blocks = [];
  for (const entry of entries) {
    const data = Buffer.from(entry.data ?? "");
    if (entry.pax) {
      const records = Buffer.from(Object.entries(entry.pax).map(([k, v]) => record(k, v)).join(""));
      blocks.push(header({name: "PaxHeader", type: "x", size: records.length}), ...padded(records));
    }
    if (entry.gnu) {
      const name = Buffer.from(entry.gnu + "\0");
      blocks.push(header({name: "././@LongLink", type: "L", size: name.length}), ...padded(name));
    }
    blocks.push(header({...entry, size: entry.size ?? data.length}), ...padded(data));
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}

module.exports = {record, refit, tar};
