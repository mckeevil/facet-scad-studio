// Renders build/icon.svg into a multi-resolution Windows .ico (and a 512 png).
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const _p2i = require('png-to-ico');
const pngToIco = typeof _p2i === 'function' ? _p2i : _p2i.default;

const svg = fs.readFileSync(path.join(__dirname, 'icon.svg'));
const sizes = [16, 24, 32, 48, 64, 128, 256];

(async () => {
  const pngs = await Promise.all(sizes.map((s) => sharp(svg).resize(s, s).png().toBuffer()));
  const ico = await pngToIco(pngs);
  fs.writeFileSync(path.join(__dirname, 'icon.ico'), ico);
  await sharp(svg).resize(512, 512).png().toFile(path.join(__dirname, 'icon.png'));
  console.log('wrote build/icon.ico (' + ico.length + ' bytes) + build/icon.png');
})().catch((e) => { console.error(e); process.exit(1); });
