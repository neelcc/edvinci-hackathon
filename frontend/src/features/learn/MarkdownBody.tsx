import Markdown from "react-markdown";
import gfm from "remark-gfm";
import math from "remark-math";
import katex from "rehype-katex";
import highlight from "rehype-highlight";
import "katex/dist/katex.min.css";
const remark = [gfm, math],
  rehype = [katex, highlight];
export default function MarkdownBody({ content }: { content: string }) {
  return (
    <Markdown
      skipHtml
      remarkPlugins={remark}
      rehypePlugins={rehype}
      components={{ img: () => null }}
    >
      {content}
    </Markdown>
  );
}
