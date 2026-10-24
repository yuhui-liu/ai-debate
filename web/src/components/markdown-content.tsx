import { memo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import remarkLatexMath from "../lib/remark-latex-math";

const components: Components = {
  a: ({ children, href, title }) => (
    <a href={href} title={title} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ),
  table: ({ children }) => (
    <div className="my-4 max-w-full overflow-x-auto rounded-md border">
      <table>{children}</table>
    </div>
  ),
};

// Keep source text intact in storage; only the presentation is Markdown.
// Raw HTML stays escaped and the renderer retains its default URL filtering.
export const MarkdownContent = memo(function MarkdownContent({
  text,
}: {
  text: string;
}) {
  return (
    <div className="markdown-content min-w-0 text-sm leading-7 [overflow-wrap:anywhere]">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath, remarkLatexMath]}
        rehypePlugins={[[rehypeKatex, { trust: false, maxSize: 20 }]]}
        components={components}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
