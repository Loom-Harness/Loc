import re,sys
s=open('/home/user/Loc/scripts/capture-frontend-snapshot.mjs').read()
root=sys.argv[1]
s=s.replace('"../out/',f'"{root}/out/').replace('from "langium/node"','from "/home/user/Loc/node_modules/langium/lib/node/index.js"').replace('from "vscode-uri"','from "/home/user/Loc/node_modules/vscode-uri/lib/esm/index.mjs"')
s=re.sub(r'const repoRoot = .*?;\n',f'const repoRoot = "{root}";\nconst [, , BLOBS, SHARD, OF] = process.argv;\n',s,count=1,flags=re.S)
# all tracked incl corpus
s=s.replace('.filter((f) => f && !f.startsWith("test/fixtures/corpus/"))','.filter(Boolean)')
s=s.replace('''const RETARGETS = ["feliz", "flutter"];''','''const RETARGETS = ["feliz", "flutter", "vue", "svelte", "angular"];''')
s=s.replace('function retarget(src, platform) {','''function retarget(src, platform) {
  if (!["feliz","flutter"].includes(platform)) {
    return src.replace(/\\bdeployable\\s+\\w+\\s*\\{[^{}]*(?:\\{[^{}]*\\}[^{}]*)*\\}/g, (b) => WEB_FRONTEND.test(b) ? b.replace(/\\bdesign:\\s*(?:"[^"]*"|[\\w@.]+)/g, "") : b)
      .replace(/\\bframework:\\s*(react|vue|svelte|angular)\\b/g, `framework: ${platform}`).replace(/,(\\s*),/g, ",$1").replace(/,(\\s*)\\}/g, "$1}").replace(/\\{(\\s*),/g, "{$1");
  }''')
s=s.replace('const out = {};\n','const out = {};\n  const mine = cells.filter((_, i) => i % Number(OF) === Number(SHARD));\n',1)
s=s.replace('for (const c of cells) {','for (const c of mine) {')
s=s.replace('''const hashes = {};''','''const hashes = {};
      for (const [p, t] of files) if (/\\.(tsx?|vue|svelte|html|dart|fs|heex|ex)$/.test(p)) { const f = path.join(BLOBS, sha(t)); if (!fs.existsSync(f)) fs.writeFileSync(f, t); }''')
# platform token
s=s.replace('''    const abs = path.join(repoRoot, c.file);
    let file = abs;''','''    const abs = path.join(repoRoot, c.file);
    let file = abs;
    const raw = fs.readFileSync(abs, "utf8");
    if (raw.includes("__PLATFORM__")) {
      file = path.join(path.dirname(abs), `.snap-node-${path.basename(abs)}`);
      fs.writeFileSync(file, raw.replaceAll("__PLATFORM__", "node"), "utf8");
      c.platform2 = true;
    } else''')
s=s.replace('} finally {\n      if (c.pack || c.platform)','} finally {\n      if (c.pack || c.platform || c.platform2)')
s=s.replace('message: String(e?.message ?? e)','message: String(e?.message ?? e).slice(0,400)')
i=s.index('if (process.argv[2] === "--diff")')
s=s[:i]+'fs.mkdirSync(BLOBS,{recursive:true});\nawait capture(`${BLOBS}/../snap-${path.basename(BLOBS)}-${SHARD}.json`);\n'
open(sys.argv[2],'w').write(s)
