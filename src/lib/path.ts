// Windows 路徑小工具（前端用，不碰檔案系統）

export function sep(p: string): string {
  return p.includes("\\") ? "\\" : "/";
}

export function basename(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

export function dirname(p: string): string {
  const i = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
  if (i <= 0) return p;
  const d = p.slice(0, i);
  return /^[A-Za-z]:$/.test(d) ? d + "\\" : d;
}

export function join(dir: string, name: string): string {
  const s = sep(dir);
  return dir.endsWith("\\") || dir.endsWith("/") ? dir + name : dir + s + name;
}

export function extname(p: string): string {
  const b = basename(p);
  const i = b.lastIndexOf(".");
  return i > 0 ? b.slice(i + 1).toLowerCase() : "";
}

export function stem(p: string): string {
  const b = basename(p);
  const i = b.lastIndexOf(".");
  return i > 0 ? b.slice(0, i) : b;
}

/** 比較路徑用：統一大小寫與斜線 */
export function norm(p: string): string {
  return p.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

export function isInside(child: string, parent: string): boolean {
  const c = norm(child);
  const p = norm(parent);
  return c === p || c.startsWith(p + "\\");
}

/** 消去路徑中的「.」與「..」（不碰檔案系統），例如 C:\a\b\..\c → C:\a\c；不會退到磁碟或網路分享根目錄之外 */
export function normalizePath(p: string): string {
  const s = p.replace(/\//g, "\\");
  const m = /^(\\\\[^\\]+\\[^\\]+|[A-Za-z]:)(.*)$/.exec(s);
  if (!m) return s;
  const out: string[] = [];
  for (const seg of m[2].split("\\")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return m[1] + "\\" + out.join("\\");
}
