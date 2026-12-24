/** Ignore placeholders from older runtimes and partial autosaves. */
export function meaningfulProjectName(...candidates: Array<string | null | undefined>) {
  return candidates
    .map((value) => {
      const raw = value?.trim();
      if (!raw) return raw;
      // Older autosaves may already have removed "Build a" before saving.
      const prompt = raw.replace(/^(?:@[\w-]+\s*)+/i, "");
      const explicit = prompt.match(/^(?:请)?(?:帮我|给我|我想要?|想要?)?(?:做|创建|开发|生成|设计|搭建|一个|一款)[^，。！？\n]{0,16}?(?:叫做?|名为|取名为?|名字叫|标题为|命名为)\s*(?:[「“《"]([^」”》"\n]{1,42})[」”》"]|([^，。！？,;；\n]{1,42}?)(?=的(?:[\u4e00-\u9fff]{0,10}(?:应用|网站|工具|小程序|系统)|App)|[，。！？,;；\n]|$))/i);
      if (explicit) return (explicit[1] ?? explicit[2]).trim();
      const named = prompt.match(/^(?:(?:please\s+)?(?:build|make|create|design|generate)\s+(?:[\w-]+\s+){1,7}|(?:[\w-]+\s+){0,5}(?:app|site|website|dashboard|tool|ledger|tracker|journal)\s+)(?:named|called)\s+(.+)$/im);
      if (named?.index === 0) {
        const quoted = named[1].match(/^["“'‘`]([^"”'’`]+)["”'’`]/);
        const title = (quoted?.[1] ?? named[1].split(/[,，。!?;:\n]|\.(?:\s|$)|\s+(?:with|that|where|for|using|—)\s+/i)[0]).trim();
        if (title && title.length <= 42) return title;
      }
      if (!/^(?:@[\w-]+\s|(?:please\s+)?(?:build|make|create|design|generate)\s)/i.test(raw)) return raw;
      const name = prompt
        .replace(/^(?:please\s+)?(?:build|make|create|design|generate)\s+(?:an?\s+)?/i, "")
        .split(/[,，。.!?\n]|\s+(?:with|that|where|for|—)\s+/i)[0].trim();
      return name.slice(0, 52);
    })
    .find((value) => value && !/^(?:untitled(?: app| — agent|-agent)?|new (?:web )?chat|未命名应用)$/i.test(value));
}
