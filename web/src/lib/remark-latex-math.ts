import type { Root } from "mdast";
import type { Handle } from "mdast-util-from-markdown";
import type {} from "mdast-util-math";
import { markdownLineEnding, markdownSpace } from "micromark-util-character";
import type { Construct, State, Tokenizer } from "micromark-util-types";
import type {} from "remark-parse";
import type { Plugin } from "unified";

declare module "micromark-util-types" {
  interface TokenTypeMap {
    latexMathText: "latexMathText";
    latexMathFlow: "latexMathFlow";
    latexMathData: "latexMathData";
  }
}

// Recognize delimiters before CommonMark consumes backslash escapes. Keeping
// this in the parser also leaves code, link destinations and HTML untouched.
const remarkLatexMath: Plugin<[], Root> = function () {
  const data = this.data();
  (data.micromarkExtensions ??= []).push({
    text: { 92: { tokenize: tokenizeMath(false) } },
    flow: { 92: { tokenize: tokenizeMath(true), concrete: true } },
  });
  (data.fromMarkdownExtensions ??= []).push({
    enter: { latexMathText: enterMath, latexMathFlow: enterMath },
    exit: {
      latexMathText(token) {
        this.exit(token);
      },
      latexMathFlow(token) {
        this.exit(token);
      },
    },
  });
};

const enterMath: Handle = function (token) {
  const source = this.sliceSerialize(token);
  const display = source.startsWith("\\[");
  const value = source.slice(2, -2).trim();
  this.enter(
    {
      type: token.type === "latexMathFlow" ? "math" : "inlineMath",
      value,
      data: {
        hName: "span",
        hProperties: {
          className: [display ? "math-display" : "math-inline"],
        },
        hChildren: [{ type: "text", value }],
      },
    },
    token,
  );
};

function tokenizeMath(flow: boolean): Tokenizer {
  return function (effects, ok, nok) {
    const context = this;
    const tokenType = flow ? "latexMathFlow" : "latexMathText";
    let close: number;
    let dataOpen = false;
    // Each line needs its own data events so micromark can splice flow chunks
    // back into document containers, including the final line without a newline.
    const consume: State = (code) => {
      if (!dataOpen) {
        effects.enter("latexMathData");
        dataOpen = true;
      }
      effects.consume(code);
      return inside;
    };
    function endData() {
      if (dataOpen) {
        effects.exit("latexMathData");
        dataOpen = false;
      }
    }
    const trailingSpace: Construct = {
      partial: true,
      tokenize(effects, ok, nok) {
        const start: State = (code) => {
          if (markdownSpace(code)) {
            effects.enter("whitespace");
            return space(code);
          }
          return end(code);
        };
        const space: State = (code) => {
          if (markdownSpace(code)) {
            effects.consume(code);
            return space;
          }
          effects.exit("whitespace");
          return end(code);
        };
        const end: State = (code) =>
          code === null || markdownLineEnding(code) ? ok(code) : nok(code);
        return start;
      },
    };

    const start: State = (code) => {
      effects.enter(tokenType);
      consume(code);
      return open;
    };
    const open: State = (code) => {
      if (code !== 91 && (flow || code !== 40)) return nok(code);
      close = code === 91 ? 93 : 41;
      effects.consume(code);
      return inside;
    };
    const inside: State = (code) => {
      // A block opener may interrupt a paragraph. The actual parse still
      // requires a closing delimiter, including during streaming updates.
      if (flow && context.interrupt) {
        endData();
        effects.exit(tokenType);
        return ok(code);
      }
      if (code === null || (flow && context.parser.lazy[context.now().line])) {
        return nok(code);
      }
      if (markdownLineEnding(code)) {
        endData();
        effects.enter("lineEnding");
        effects.consume(code);
        effects.exit("lineEnding");
        return inside;
      }
      consume(code);
      return code === 92 ? afterBackslash : inside;
    };
    const afterBackslash: State = (code) => {
      if (code === close) {
        effects.consume(code);
        endData();
        effects.exit(tokenType);
        return flow ? effects.attempt(trailingSpace, ok, nok) : ok;
      }
      // A TeX line break (\\) must not turn its second slash into a closer.
      if (code === 92) {
        effects.consume(code);
        return inside;
      }
      return inside(code);
    };
    return start;
  };
}

export default remarkLatexMath;
