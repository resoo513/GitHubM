// AI V2 — 用户自定义技能：内置技能之外，允许用户"安装"自己的技能
//
// 存储方式与角色卡一致：按登录用户隔离存进 localStorage，随装随用，不上传任何服务器。
import type { AgentSkill } from './skills';
import { strFromU8, unzipSync } from 'fflate';

const SKILLS_PREFIX = 'githubm_ai_custom_skills:';
const MAX_CUSTOM_SKILLS = 50;
const MAX_CONTENT = 20000;

function safeLogin(login?: string): string {
  return encodeURIComponent(login || 'anonymous');
}

/** 把用户输入的「关键词」文本拆成数组：支持逗号/顿号/空格/英文逗号 */
export function parseKeywords(raw: string): string[] {
  return raw
    .split(/[,，、\s]+/)
    .map(item => item.trim())
    .filter(Boolean)
    .slice(0, 30);
}

function isValidSkill(item: unknown): item is AgentSkill {
  if (!item || typeof item !== 'object') return false;
  const skill = item as Partial<AgentSkill>;
  return Boolean(
    skill.id &&
    skill.title &&
    typeof skill.content === 'string' &&
    skill.content.trim() &&
    Array.isArray(skill.keywords),
  );
}

export function loadCustomSkills(login?: string): AgentSkill[] {
  try {
    const raw = localStorage.getItem(`${SKILLS_PREFIX}${safeLogin(login)}`);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidSkill).map(skill => ({
      id: String(skill.id),
      title: String(skill.title),
      description: String(skill.description || ''),
      keywords: parseKeywords((skill.keywords || []).join(',')),
      content: String(skill.content).slice(0, MAX_CONTENT),
    }));
  } catch {
    return [];
  }
}

function writeCustomSkills(login: string | undefined, skills: AgentSkill[]): void {
  localStorage.setItem(
    `${SKILLS_PREFIX}${safeLogin(login)}`,
    JSON.stringify(skills.slice(0, MAX_CUSTOM_SKILLS)),
  );
}

/** 保存（新增或覆盖同名 id）一个自定义技能；返回是否成功。 */
export function saveCustomSkill(
  login: string | undefined,
  input: { id?: string; title: string; description?: string; keywords: string | string[]; content: string },
): AgentSkill | null {
  const title = input.title.trim();
  const content = input.content.trim();
  if (!title || !content) return null;

  const keywords = Array.isArray(input.keywords) ? parseKeywords(input.keywords.join(',')) : parseKeywords(input.keywords);
  if (!keywords.length) return null;

  const id = input.id || `custom-${Date.now().toString(36)}`;
  const skill: AgentSkill = {
    id,
    title,
    description: (input.description || '').trim(),
    keywords,
    content: content.slice(0, MAX_CONTENT),
  };

  const existing = loadCustomSkills(login);
  const next = existing.some(item => item.id === id)
    ? existing.map(item => (item.id === id ? skill : item))
    : [skill, ...existing];
  writeCustomSkills(login, next);
  return skill;
}

export function deleteCustomSkill(login: string | undefined, id: string): void {
  writeCustomSkills(login, loadCustomSkills(login).filter(skill => skill.id !== id));
}

export function countCustomSkills(login?: string): number {
  return loadCustomSkills(login).length;
}

// ──────────────────────────────────────────────────────────────
// 导入：SKILL.md（带 YAML frontmatter）/ 技能包 zip
// ──────────────────────────────────────────────────────────────

export interface ParsedSkillMd {
  title: string;
  description: string;
  keywords: string[];
  content: string;
}

/** 解析 SKILL.md：支持 frontmatter（name/description/keywords）+ 正文 */
export function parseSkillMarkdown(raw: string): ParsedSkillMd | null {
  const text = (raw || '').replace(/\r\n/g, '\n').trim();
  if (!text) return null;

  let body = text;
  let title = '';
  let description = '';
  let keywords: string[] = [];

  const fm = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (fm) {
    const meta = fm[1];
    body = (fm[2] || '').trim();
    for (const line of meta.split('\n')) {
      const m = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
      if (!m) continue;
      const key = m[1].toLowerCase();
      const value = m[2].trim().replace(/^["']|["']$/g, '');
      if (key === 'name') title = value;
      else if (key === 'description') description = value;
      else if (key === 'keywords' || key === 'tags') {
        keywords = parseKeywords(value.replace(/^\[|\]$/g, ''));
      }
    }
  }

  if (!title) {
    const heading = body.match(/^#\s+(.+)$/m);
    title = heading ? heading[1].trim() : '';
  }
  if (!title) return null;
  if (!body.trim()) return null;

  // 没写 keywords 时，用标题里的词兑兄
  if (!keywords.length) {
    keywords = parseKeywords(title.replace(/[「」【】()（）]/g, ' '));
  }
  if (!keywords.length) return null;

  return { title, description, keywords, content: body.trim() };
}

/** 从技能包 zip 里提取所有 SKILL.md / prompt.md，返回解析结果数组 */
export function parseSkillZip(data: Uint8Array): ParsedSkillMd[] {
  const out: ParsedSkillMd[] = [];
  const files = unzipSync(data);
  for (const [name, bytes] of Object.entries(files)) {
    const base = name.split('/').pop()?.toLowerCase() || '';
    if (base !== 'skill.md' && base !== 'prompt.md') continue;
    if (bytes.length > 512 * 1024) continue; // 单个技能文件不超 512KB
    const text = strFromU8(bytes);
    const parsed = parseSkillMarkdown(text);
    if (parsed) out.push(parsed);
  }
  return out;
}

/** 批量安装（跳过重复标题），返回实际安装数量 */
export function installParsedSkills(login: string | undefined, list: ParsedSkillMd[]): number {
  const existing = loadCustomSkills(login);
  let installed = 0;
  for (const item of list) {
    const dup = existing.some(s => s.title === item.title && s.content === item.content);
    if (dup) continue;
    const saved = saveCustomSkill(login, {
      title: item.title,
      description: item.description,
      keywords: item.keywords,
      content: item.content,
    });
    if (saved) installed++;
  }
  return installed;
}
