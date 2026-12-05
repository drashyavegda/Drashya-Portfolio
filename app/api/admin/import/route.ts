import { NextResponse } from 'next/server';
import { getAdmin } from '@/lib/auth';
import { inflateRawSync } from 'node:zlib';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

type ImportKind = 'certificate' | 'project';
const MAX_UPLOAD = 20 * 1024 * 1024;

function jsonFromText(text: string): Record<string, unknown> {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('AI did not return valid structured data.');
  return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
}

async function askGemini(prompt: string, parts: Array<Record<string, unknown>>) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('AI import needs GEMINI_API_KEY configured in Vercel environment variables.');
  const model = process.env.GEMINI_MODEL || 'gemini-1.5-flash';
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }, ...parts] }],
      generationConfig: { temperature: 0.2, responseMimeType: 'application/json' },
    }),
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`AI provider error (${response.status}): ${detail.slice(0, 240)}`);
  }
  const data = await response.json() as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
  return jsonFromText(text);
}

async function askOpenAI(prompt: string, parts: Array<Record<string, unknown>>) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('Configure GEMINI_API_KEY or OPENAI_API_KEY in Vercel environment variables to enable AI import.');
  const content: Array<Record<string, unknown>> = [{ type: 'text', text: prompt }];
  for (const part of parts) {
    if (typeof part.text === 'string') content.push({ type: 'text', text: part.text });
    else if (part.inlineData && typeof part.inlineData === 'object') {
      const inline = part.inlineData as { mimeType?: string; data?: string };
      if (inline.mimeType === 'application/pdf') throw new Error('PDF certificate reading requires GEMINI_API_KEY. Image certificates and project imports can use OpenAI.');
      content.push({ type: 'image_url', image_url: { url: `data:${inline.mimeType};base64,${inline.data}` } });
    }
  }
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content }],
    }),
  });
  if (!response.ok) throw new Error(`OpenAI import failed (${response.status}).`);
  const data = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
  return jsonFromText(data.choices?.[0]?.message?.content || '');
}

function zipText(buffer: Buffer): string {
  const chunks: string[] = [];
  let offset = 0;
  let total = 0;
  while (offset + 30 < buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const name = buffer.toString('utf8', offset + 30, offset + 30 + nameLength);
    const dataStart = offset + 30 + nameLength + extraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length || !compressedSize) break;
    const ignored = /(^|\/)(node_modules|\.git|\.next|dist|build|coverage|vendor)(\/|$)|\.(png|jpe?g|gif|webp|ico|pdf|zip|lock)$/i.test(name);
    if (!ignored && /\.(md|mdx|json|ts|tsx|js|jsx|py|html|css|scss|yml|yaml|toml|txt|sql|java|cpp|c|cs|go|rs)$/i.test(name)) {
      try {
        const raw = method === 0 ? buffer.subarray(dataStart, dataEnd) : method === 8 ? inflateRawSync(buffer.subarray(dataStart, dataEnd)) : null;
        if (raw) {
          const value = raw.toString('utf8').slice(0, 7000);
          if (value.trim()) {
            chunks.push(`\n--- ${name} ---\n${value}`);
            total += value.length;
          }
        }
      } catch { /* Skip unreadable archive entries. */ }
    }
    offset = dataEnd;
    if (total > 50000) break;
  }
  return chunks.join('\n').slice(0, 55000);
}

async function githubContext(url: string): Promise<{ text: string; canonical: string }> {
  const match = url.match(/^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)(?:\.git)?\/?$/i);
  if (!match) throw new Error('Enter a repository URL like https://github.com/owner/repository.');
  const [, owner, repo] = match;
  const headers: Record<string, string> = { Accept: 'application/vnd.github+json', 'User-Agent': 'portfolio-project-import' };
  if (process.env.GITHUB_PERSONAL_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_PERSONAL_TOKEN}`;
  const api = `https://api.github.com/repos/${owner}/${repo}`;
  const metaRes = await fetch(api, { headers, cache: 'no-store' });
  if (!metaRes.ok) throw new Error(metaRes.status === 404 ? 'Repository not found or private. Configure GITHUB_PERSONAL_TOKEN for private repositories.' : `GitHub request failed (${metaRes.status}).`);
  const meta = await metaRes.json() as { default_branch?: string; html_url?: string; description?: string };
  const treeRes = await fetch(`${api}/git/trees/${encodeURIComponent(meta.default_branch || 'main')}?recursive=1`, { headers, cache: 'no-store' });
  if (!treeRes.ok) throw new Error('Could not read repository file tree.');
  const tree = await treeRes.json() as { tree?: Array<{ path: string; type: string; size?: number }> };
  const chosen = (tree.tree || []).filter((f) => f.type === 'blob' && (f.path === 'README.md' || /(^|\/)(package.json|requirements.txt|pyproject.toml|Cargo.toml|go.mod|pom.xml|build.gradle|vite.config.[jt]s|next.config.[jt]s|\.env.example)$/i.test(f.path) || /\.(ts|tsx|js|jsx|py|html|css|sql)$/i.test(f.path)) && !/(node_modules|\.git|dist|build|\.next|lock)/i.test(f.path)).sort((a,b) => (a.path === 'README.md' ? -2 : a.path.endsWith('package.json') ? -1 : 0) - (b.path === 'README.md' ? -2 : b.path.endsWith('package.json') ? -1 : 0)).slice(0, 18);
  const files = await Promise.all(chosen.map(async (f) => {
    const r = await fetch(`https://raw.githubusercontent.com/${owner}/${repo}/${meta.default_branch || 'main'}/${f.path}`, { cache: 'no-store' });
    return r.ok ? `\n--- ${f.path} ---\n${(await r.text()).slice(0, 5000)}` : '';
  }));
  return { text: `Repository: ${meta.html_url || url}\nDescription: ${meta.description || 'Not provided'}\n${files.join('\n')}`.slice(0, 55000), canonical: meta.html_url || url };
}

export async function POST(req: Request) {
  if (!(await getAdmin())) return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
  try {
    const form = await req.formData();
    const kind = String(form.get('kind') || '') as ImportKind;
    if (kind !== 'certificate' && kind !== 'project') return NextResponse.json({ ok: false, error: 'Invalid import type.' }, { status: 400 });

    let parts: Array<Record<string, unknown>> = [];
    let context = '';
    let sourceUrl = '';
    if (kind === 'certificate') {
      const file = form.get('file');
      if (!(file instanceof File) || file.size === 0) return NextResponse.json({ ok: false, error: 'Choose a certificate file first.' }, { status: 400 });
      if (file.size > MAX_UPLOAD) return NextResponse.json({ ok: false, error: 'Maximum file size is 20 MB.' }, { status: 400 });
      const mime = file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : '');
      if (!['application/pdf', 'image/jpeg', 'image/png', 'image/webp'].includes(mime)) return NextResponse.json({ ok: false, error: 'Use a PDF, JPG, PNG or WebP certificate.' }, { status: 400 });
      const bytes = Buffer.from(await file.arrayBuffer());
      parts = [{ inlineData: { mimeType: mime, data: bytes.toString('base64') } }];
      context = `Uploaded certificate filename: ${file.name}. Extract only information visibly present in the certificate.`;
    } else {
      const githubUrl = String(form.get('githubUrl') || '').trim();
      const file = form.get('file');
      if (githubUrl) {
        const repo = await githubContext(githubUrl);
        context = repo.text;
        sourceUrl = repo.canonical;
      } else if (file instanceof File && file.size > 0) {
        if (file.size > MAX_UPLOAD) return NextResponse.json({ ok: false, error: 'Maximum ZIP size is 20 MB.' }, { status: 400 });
        if (!file.name.toLowerCase().endsWith('.zip')) return NextResponse.json({ ok: false, error: 'Upload a .zip project archive.' }, { status: 400 });
        context = zipText(Buffer.from(await file.arrayBuffer()));
        if (!context.trim()) throw new Error('Could not read source files from this ZIP. Please include a README, package/config files or source code.');
      } else return NextResponse.json({ ok: false, error: 'Upload a ZIP or enter a GitHub repository URL.' }, { status: 400 });
      parts = [{ text: context }];
    }

    const prompt = kind === 'certificate'
      ? 'Read this genuine certificate and return JSON only with keys title, org, date. date must be YYYY-MM-DD or empty string. Do not guess missing values; use empty strings. title should be a concise exact certificate/achievement title. org is the issuing organization.'
      : 'Analyse this real software project. Return JSON only with keys title, slug, category, description, technologies (string array), highlights (string array), caseStudy (object with problem, solution, process, challenges, results), githubUrl. Only report facts supported by supplied files. Do not invent results, metrics, features, libraries or deployment status. If a field is unsupported, use empty string or empty array. Keep caseStudy.results empty unless actual results are documented. Use a concise URL-safe slug.';
    const aiPrompt = prompt + (kind === 'certificate' ? '\n' + context : '');
    const result = process.env.GEMINI_API_KEY ? await askGemini(aiPrompt, parts) : await askOpenAI(aiPrompt, parts);
    if (kind === 'project' && sourceUrl) result.githubUrl = sourceUrl;
    return NextResponse.json({ ok: true, data: result });
  } catch (err) {
    console.error('Admin import error:', err);
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : 'Import failed.' }, { status: 500 });
  }
}
