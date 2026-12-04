/**
 * LOCAL PATCH (practice-orchestrator): papers and answer keys typeset with
 * real LaTeX (pdflatex). Exam layout: a cover page (instructions, total-time
 * and per-question score/time table), then each question on its own page
 * with ruled working space down to the bottom and a "time taken" box in the
 * right margin. Questions are Markdown + $…$ LaTeX, converted via mdast.
 *
 * Needs a TeX install with pdflatex (MacTeX, BasicTeX or TinyTeX); only the
 * core packages (amsmath, amssymb, geometry, xcolor, lmodern, booktabs) are
 * used so a minimal install works.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { fromMarkdown } from "mdast-util-from-markdown";
import { math } from "micromark-extension-math";
import { mathFromMarkdown } from "mdast-util-math";
import type { Paper } from "../core/practice.ts";

type Node = { type: string; value?: string; depth?: number; ordered?: boolean; start?: number | null; children?: Node[] };

// pdflatex reads UTF-8 text but not maths symbols typed as Unicode.
const UNICODE_MATH: Record<string, string> = {
	"≤": "\\le", "≥": "\\ge", "≠": "\\ne", "≈": "\\approx", "≡": "\\equiv", "±": "\\pm", "∓": "\\mp", "×": "\\times", "÷": "\\div", "·": "\\cdot",
	"∞": "\\infty", "∂": "\\partial", "∇": "\\nabla", "∫": "\\int", "∬": "\\iint", "∭": "\\iiint", "∮": "\\oint", "∑": "\\sum", "∏": "\\prod", "√": "\\sqrt",
	"→": "\\to", "←": "\\leftarrow", "↦": "\\mapsto", "⇒": "\\Rightarrow", "⇔": "\\Leftrightarrow", "∈": "\\in", "∉": "\\notin", "⊂": "\\subset", "⊆": "\\subseteq",
	"∪": "\\cup", "∩": "\\cap", "∅": "\\emptyset", "∀": "\\forall", "∃": "\\exists", "ℝ": "\\mathbb{R}", "ℕ": "\\mathbb{N}", "ℤ": "\\mathbb{Z}", "ℚ": "\\mathbb{Q}", "ℂ": "\\mathbb{C}",
	"α": "\\alpha", "β": "\\beta", "γ": "\\gamma", "δ": "\\delta", "ε": "\\varepsilon", "ζ": "\\zeta", "η": "\\eta", "θ": "\\theta", "ι": "\\iota", "κ": "\\kappa",
	"λ": "\\lambda", "μ": "\\mu", "ν": "\\nu", "ξ": "\\xi", "π": "\\pi", "ρ": "\\rho", "σ": "\\sigma", "τ": "\\tau", "φ": "\\varphi", "χ": "\\chi", "ψ": "\\psi", "ω": "\\omega",
	"Γ": "\\Gamma", "Δ": "\\Delta", "Θ": "\\Theta", "Λ": "\\Lambda", "Π": "\\Pi", "Σ": "\\Sigma", "Φ": "\\Phi", "Ψ": "\\Psi", "Ω": "\\Omega",
	"²": "^{2}", "³": "^{3}", "°": "^{\\circ}", "′": "'", "−": "-", "…": "\\ldots", "⋯": "\\cdots",
};
const UNICODE_RE = new RegExp(`[${Object.keys(UNICODE_MATH).join("")}]`, "g");
const mathUnicode = (s: string) => s.replace(UNICODE_RE, (c) => `${UNICODE_MATH[c]} `).replace(/ ([}^_])/g, "$1");

/** Plain text → LaTeX text (specials escaped, stray maths symbols set as maths). */
export function texText(s: string): string {
	return s
		.replace(/\\/g, "\u0000")
		.replace(/([#$%&_{}])/g, "\\$1")
		.replace(/~/g, "\\textasciitilde{}").replace(/\^/g, "\\textasciicircum{}")
		.replace(/\u0000/g, "\\textbackslash{}")
		.replace(/[<>|]/g, (c) => `$${c === "|" ? "\\vert" : c}$`)
		.replace(UNICODE_RE, (c) => `$${UNICODE_MATH[c]}$`);
}

function toTex(node: Node): string {
	const kids = (sep = "") => (node.children ?? []).map(toTex).join(sep);
	switch (node.type) {
		case "root": return kids("\n\n");
		case "paragraph": return kids();
		case "text": return texText(node.value ?? "");
		case "emphasis": return `\\emph{${kids()}}`;
		case "strong": return `\\textbf{${kids()}}`;
		case "delete": return kids();
		case "inlineCode": return `\\texttt{${texText(node.value ?? "")}}`;
		case "code": return `\\begin{quote}\\ttfamily ${texText(node.value ?? "").replace(/\n/g, "\\\\\n")}\\end{quote}`;
		case "inlineMath": return `$${mathUnicode(node.value ?? "")}$`;
		case "math": {
			const body = mathUnicode((node.value ?? "").trim());
			// An aligned/cases environment the author wrote stays as written.
			return /\\begin\{(align\*?|gather\*?|multline\*?|equation\*?)\}/.test(body) ? body : `\\[\n${body}\n\\]`;
		}
		case "heading": return `\\par\\medskip\\noindent\\textbf{${kids()}}\\par`;
		case "list": return node.ordered
			? `\\begin{enumerate}${node.start && node.start !== 1 ? `\\setcounter{enumi}{${node.start - 1}}` : ""}\n${kids("\n")}\n\\end{enumerate}`
			: `\\begin{itemize}\n${kids("\n")}\n\\end{itemize}`;
		case "listItem": return `\\item ${kids("\n\n")}`;
		case "blockquote": return `\\begin{quote}${kids("\n\n")}\\end{quote}`;
		case "break": return "\\\\\n";
		case "thematicBreak": return "\\par\\medskip\\hrule\\medskip";
		case "link": return kids();
		case "html": return texText(node.value ?? "");
		case "table": return `\\begin{center}\\begin{tabular}{${"l".repeat(node.children?.[0]?.children?.length ?? 1)}}\n${(node.children ?? []).map((row) => (row.children ?? []).map(toTex).join(" & ")).join(" \\\\\n")}\n\\end{tabular}\\end{center}`;
		case "tableCell": return kids();
		default: return node.children ? kids() : texText(node.value ?? "");
	}
}

/** Markdown + $…$ / $$…$$ (or \( \) / \[ \]) → LaTeX body text. */
export function mdToTex(md: string): string {
	const normalized = md
		.replace(/\\\[([\s\S]+?)\\\]/g, (_, m: string) => `\n$$\n${m.trim()}\n$$\n`)
		.replace(/\\\(([\s\S]+?)\\\)/g, (_, m: string) => `$${m.trim()}$`)
		// $$…$$ written inside a line is still display maths.
		.replace(/\$\$([\s\S]+?)\$\$/g, (_, m: string) => `\n$$\n${m.trim()}\n$$\n`)
		// Bare environments the author wrote outside $$ become display maths.
		.replace(/(^|\n)(\\begin\{(align\*?|gather\*?|cases|aligned|pmatrix|bmatrix|vmatrix)\}[\s\S]*?\\end\{\3\})/g, (_, pre: string, env: string) => `${pre}\n$$\n${env}\n$$\n`);
	const tree = fromMarkdown(normalized, { extensions: [math()], mdastExtensions: [mathFromMarkdown()] }) as unknown as Node;
	return toTex(tree);
}

const PREAMBLE = String.raw`\documentclass[11pt,a4paper]{article}
\usepackage[T1]{fontenc}
\usepackage{lmodern}
\usepackage{amsmath,amssymb}
\usepackage{xcolor}
\usepackage{booktabs}
\usepackage{microtype}
\usepackage[a4paper,top=18mm,bottom=20mm,left=20mm,right=50mm,marginparwidth=36mm,marginparsep=6mm,headheight=14pt,headsep=6mm]{geometry}
\definecolor{rule}{gray}{0.78}
\setlength{\parindent}{0pt}
\setlength{\parskip}{6pt plus 2pt}
\allowdisplaybreaks
\makeatletter
% Start a new page unless #1 of space is left (the needspace package's trick).
\newcommand\needspace[1]{\par\penalty-100\begingroup\setlength{\dimen@}{#1}\vskip\z@\@plus\dimen@\penalty-100\vskip\z@\@plus-\dimen@\vskip\dimen@\penalty9999\vskip-\dimen@\vskip\z@skip\endgroup}
\makeatother
% Ruled working space from here down to the bottom of the page.
\newcommand\workingspace{\par\vspace{5mm}\leaders\vbox to 8mm{\vfil\hbox to\linewidth{\color{rule}\leaders\hrule height 0.4pt\hfill}}\vfill\null}
\newcommand\timebox[1]{\marginpar{\vspace*{-1mm}\fbox{\parbox{\dimexpr\marginparwidth-2\fboxsep-2\fboxrule}{\small\textbf{Q#1 time}\\[3mm]
  {\footnotesize started}\\[5mm]\textcolor{gray}{\hrule}\vspace{3mm}{\footnotesize taken}\\[5mm]\mbox{}\hfill{\footnotesize min}\\[-1mm]\textcolor{gray}{\hrule}\vspace{1mm}}}}}
\newcommand\qhead[2]{\noindent{\large\bfseries Question #1}\quad{\color{black!60}[#2]}\par\nobreak\vspace{2pt}}
\newcommand\answerbox[2]{\fbox{\parbox[c][#2][c]{#1}{\mbox{}}}}
`;

const marksLabel = (m: number) => `${m} mark${m === 1 ? "" : "s"}`;

/** The printable paper: cover page, then one question per page. */
export function paperTex(paper: Paper, course: string): string {
	const total = paper.questions.reduce((s, q) => s + q.marks, 0);
	const rows = paper.questions.map((q) => `${q.n} & ${q.marks} & \\answerbox{16mm}{6mm} & \\answerbox{16mm}{6mm} \\\\[1mm]`).join("\n");
	const questions = paper.questions.map((q) => {
		// Long answers (or an explicit big working space) get a continuation page.
		const extra = (q.space ?? 0) > 26 || q.marks >= 15;
		return String.raw`\newpage
\timebox{${q.n}}\qhead{${q.n}}{${marksLabel(q.marks)}}
${mdToTex(q.text)}
\workingspace
${extra ? String.raw`\newpage
\noindent{\bfseries Question ${q.n} (continued)}\par
\workingspace` : ""}`;
	}).join("\n");
	return String.raw`${PREAMBLE}
\begin{document}
\thispagestyle{empty}
{\small ${texText(course)}}\par\vspace{2mm}
{\LARGE\bfseries ${texText(paper.title)}\par}\vspace{3mm}
Time allowed: \textbf{${paper.durationMinutes} minutes}\qquad Total: \textbf{${total} marks}\qquad Questions: \textbf{${paper.questions.length}}\par\vspace{6mm}
\begin{tabular}{@{}lll@{}}
Date: \answerbox{38mm}{8mm} & \quad Total time: \answerbox{30mm}{8mm} & \quad Score: \answerbox{24mm}{8mm}\ /${total}
\end{tabular}\par\vspace{8mm}
${paper.instructions ? `\\textbf{Instructions.} ${mdToTex(paper.instructions)}\\par\\vspace{4mm}` : ""}
\textbf{While you work:} each question has its own page. When you start a question, write the clock time in the \emph{started} line of the box in its margin; when you move on, write the minutes you spent in \emph{taken}.\par\vspace{6mm}
\begin{tabular}{@{}cccc@{}}
\toprule
\textbf{Question} & \textbf{Marks} & \textbf{Score} & \textbf{Time (min)} \\
\midrule
${rows}
\bottomrule
\end{tabular}
${questions}
\end{document}
`;
}

/** The answer key: questions in flow, each with its worked solution. */
export function keyTex(paper: Paper, course: string): string {
	const body = paper.questions.map((q) => String.raw`\needspace{0.3\textheight}
\qhead{${q.n}}{${marksLabel(q.marks)}}
{\color{black!70}${mdToTex(q.text)}\par}
\vspace{2mm}\noindent\textbf{Solution.}\par
${mdToTex(q.solution)}
\par\vspace{4mm}{\color{rule}\hrule}\vspace{4mm}`).join("\n");
	return String.raw`${PREAMBLE}
\begin{document}
{\small ${texText(course)}}\par\vspace{1mm}
{\Large\bfseries ${texText(paper.title)} --- answer key\par}\vspace{1mm}
{\small Don't open this until you've finished the paper.}\par\vspace{6mm}
${body}
\end{document}
`;
}

/** iPad mode: the cover and each question as its own tightly cropped page
 *  (rendered to images for the iPad Scratchpad). */
export function ipadTex(paper: Paper, course: string): string {
	const total = paper.questions.reduce((s, q) => s + q.marks, 0);
	const cover = String.raw`\begin{lhpage}
{\small ${texText(course)}}\par\vspace{2mm}
{\LARGE\bfseries ${texText(paper.title)}\par}\vspace{4mm}
Time allowed: \textbf{${paper.durationMinutes} minutes}\qquad Total: \textbf{${total} marks}\qquad Questions: \textbf{${paper.questions.length}}\par\vspace{4mm}
${paper.instructions ? `\\textbf{Instructions.} ${mdToTex(paper.instructions)}\\par\\vspace{3mm}` : ""}
\end{lhpage}`;
	const questions = paper.questions.map((q) => String.raw`\begin{lhpage}
\qhead{${q.n}}{${marksLabel(q.marks)}}
${mdToTex(q.text)}
\end{lhpage}`).join("\n");
	return String.raw`\documentclass[11pt,border=4mm,multi=lhpage]{standalone}
\newenvironment{lhpage}{\begin{minipage}{150mm}\setlength{\parskip}{6pt plus 2pt}}{\end{minipage}}
\usepackage[T1]{fontenc}
\usepackage{lmodern}
\usepackage{amsmath,amssymb}
\usepackage{xcolor}
\usepackage{microtype}
\setlength{\parindent}{0pt}
\setlength{\parskip}{6pt plus 2pt}
\newcommand\qhead[2]{\noindent{\large\bfseries Question #1}\quad{\color{black!60}[#2]}\par\nobreak\vspace{2pt}}
\begin{document}
${cover}
${questions}
\end{document}
`;
}

// ─── compiling ───────────────────────────────────────────────────────────────

let cachedPdflatex: string | null | undefined;
/** pdflatex from PATH or the usual TeX installs (the app's PATH is minimal). */
export function findPdflatex(): string | null {
	if (cachedPdflatex !== undefined) return cachedPdflatex;
	const home = os.homedir();
	const candidates = [
		process.env.LH_PDFLATEX,
		...(process.env.PATH ?? "").split(path.delimiter).filter(Boolean).map((d) => path.join(d, "pdflatex")),
		"/Library/TeX/texbin/pdflatex", "/usr/local/bin/pdflatex", "/opt/homebrew/bin/pdflatex", "/usr/bin/pdflatex",
		...["universal-darwin", "x86_64-darwin", "aarch64-darwin", "x86_64-linux"].map((a) => path.join(home, "Library", "TinyTeX", "bin", a, "pdflatex")),
		path.join(home, ".TinyTeX", "bin", "x86_64-linux", "pdflatex"),
	];
	cachedPdflatex = candidates.find((c) => !!c && fs.existsSync(c)) ?? null;
	return cachedPdflatex;
}

export class LatexError extends Error {}

/** Compile a LaTeX document to PDF bytes. Errors quote the failing source line. */
export async function compileTex(source: string): Promise<Buffer> {
	const pdflatex = findPdflatex();
	if (!pdflatex) throw new LatexError("No LaTeX found (pdflatex). Install MacTeX, BasicTeX or TinyTeX.");
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-paper-"));
	try {
		fs.writeFileSync(path.join(dir, "paper.tex"), source);
		const bin = path.dirname(fs.realpathSync(pdflatex));
		const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? "/usr/bin:/bin"}`, openin_any: "p", openout_any: "p", shell_escape: "f" };
		const run = () => new Promise<void>((resolve, reject) => {
			execFile(pdflatex, ["-interaction=nonstopmode", "-halt-on-error", "-no-shell-escape", "paper.tex"], { cwd: dir, env, timeout: 90_000, maxBuffer: 8 * 1024 * 1024 }, (error) => error ? reject(error) : resolve());
		});
		try { await run(); }
		catch {
			const log = fs.existsSync(path.join(dir, "paper.log")) ? fs.readFileSync(path.join(dir, "paper.log"), "latin1") : "";
			const bang = log.split("\n").findIndex((l) => l.startsWith("!"));
			const lines = source.split("\n");
			const at = /l\.(\d+)/.exec(log.slice(log.indexOf("\n!")))?.[1];
			const context = at ? lines.slice(Math.max(0, Number(at) - 2), Number(at) + 1).join("\n") : "";
			throw new LatexError(`LaTeX could not typeset the paper: ${bang >= 0 ? log.split("\n").slice(bang, bang + 3).join(" ").trim() : "unknown error"}${context ? `\nAround:\n${context}` : ""}\nFix the LaTeX in that question (standard amsmath only; no custom packages) and try again.`);
		}
		return fs.readFileSync(path.join(dir, "paper.pdf"));
	} finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
