// Only these reviewed environments may supply executable starters or package names.
// Never put a name returned by a planner or extracted from prose in an npm command.
export const webStacks = {
  react: { title: "React 19", version: "19.2.7", file: "App.tsx", packages: {}, rule: "Use React with ReactDOM createRoot and real JSX components." },
  vue: {
    title: "Vue 3",
    version: "3.5.48",
    file: "App.vue",
    packages: { vue: "3.5.48", "@vitejs/plugin-vue": "6.0.3", "vue-tsc": "3.2.2" },
    rule: "Use a Vue single-file component with <script setup lang='ts'>, refs and <template>. Preserve main.ts and createApp. No JSX or React.",
  },
  angular: {
    title: "Angular 20",
    version: "20.3.15",
    file: "app.component.ts",
    packages: {
      "@angular/core": "20.3.15",
      "@angular/common": "20.3.15",
      "@angular/compiler": "20.3.15",
      "@angular/platform-browser": "20.3.15",
      rxjs: "7.8.2",
      tslib: "2.8.1",
    },
    rule: "Angular JIT, standalone, zoneless. Export default class App and apply Component({selector:'#root',standalone:true,template:...})(App) after it, without decorator syntax. Use Angular signals and native Angular template bindings. Keep bootstrapApplication in main.ts.",
  },
  svelte: {
    title: "Svelte 5",
    version: "5.46.1",
    file: "App.svelte",
    packages: { svelte: "5.46.1", "@sveltejs/vite-plugin-svelte": "6.2.1" },
    rule: "Write a Svelte 5 single-file component with native markup, $state and event handlers. Keep main.ts and mount unchanged.",
  },
  vanilla: {
    title: "Vanilla JavaScript",
    version: "",
    file: "render.js",
    packages: {},
    rule: "Write plain JavaScript. Export default function render(root) and synchronously mount DOM under root. No JSX or framework libraries. Preserve the platform's main.js entry.",
  },
} as const;
export type WebStack = keyof typeof webStacks;
export type Selection = { ok: true; stack: WebStack; explicit: boolean } | { ok: false; reason: string };

const names: Record<string, WebStack> = {
  react: "react",
  reactjs: "react",
  vue: "vue",
  vuejs: "vue",
  angular: "angular",
  svelte: "svelte",
  vanilla: "vanilla",
  vanillajs: "vanilla",
  vanillajavascript: "vanilla",
  原生js: "vanilla",
  原生javascript: "vanilla",
  纯html: "vanilla",
  原生html: "vanilla",
};
const label =
  /(?<![a-z0-9_])(react\s+native|react(?:\.?js)?|vue(?:\.?js)?|angularjs|angular|sveltekit|svelte|vanilla(?:\s*(?:javascript|js))?|(?:原生\s*(?:javascript|js|html)|纯\s*html)|flutter(?:\s*web)?|dart|agral|next\.?js|nuxt(?:\.?js)?|solid(?:\.?js)?|preact|astro|qwik|blazor|fastapi|django|flask|spring\s*boot|python|golang|go|rust|php|laravel|express(?:\.?js)?|nestjs|rails|dotnet|electron|tauri)(?![a-z_])(?:\s*[@v]?\s*(\d+(?:\.\d+){0,2}))?/gi;
const asks =
  /(?:用|选|基于|通过|指定|选定|选择为|请选择|偏好|必须使用|切换到|换成|改成|改为|搭配|开发|创建|实现|使用|技术栈|框架|前端|后端|采用|要求|选择|必须是|需要|我要|做|写|\b(?:with|via|use|using|in|on|prefer|build|create|make|stack|framework|from|to|frontend|backend))\s*(?:一?[个款]|an?\s+|the\s+)?\s*[:：=]?\s*$/i;
const excluded =
  /(?:没有|无需|不要|不再|不|禁止|避免|拒绝|排除|\bwithout|\bavoid(?:\s+using)?|\bno|\bnot|\bdon't|\binstead of)\s*(?:用|采用|使用|基于|use|using)?\s*$/i;
const migration = /^\s*(?:项目)?\s*(?:迁移|切换|转为|改为|改成|换成|替换|to\b|into\b)/i;

export function selectStack(input: string, existing?: WebStack): Selection {
  const text = input.normalize("NFKC").replace(/[`*]/g, "").trim();
  const requested = new Set<WebStack>(),
    denied = new Set<WebStack>();
  if (/(?:只用|仅用|只使用|纯|原生)\s*html|(?:不用|不要|不使用|无需)\s*(?:任何)?框架|\b(?:no frameworks?|framework.free|plain javascript)\b/i.test(text))
    requested.add("vanilla");
  for (const match of text.matchAll(label)) {
    const token = match[1].toLowerCase().replace(/[.\s]/g, "");
    const stack = Object.hasOwn(names, token) ? names[token] : undefined;
    const before = text.slice(Math.max(0, match.index! - 70), match.index);
    const after = text.slice(match.index! + match[0].length);
    if (excluded.test(before)) {
      if (stack) denied.add(stack);
      continue;
    }
    if (/^(?:改|修改|更新)?(?:主?标题|文案|按钮文字|名称)(?:改成|改为|换成|设为|为)/.test(before)) continue;
    if (
      migration.test(after) ||
      /(?:介绍|学习|比较|对比|关于|讲解|讲|教程|文案|标题|名为|包含|搜索|\babout|\bexplain|\blearn|\bcompare|\btitled)\s*$/i.test(before) ||
      /^\s*(?:教程|课程|学习资料|文档|新闻|面试题|tutorials?\b|course\b)/i.test(after)
    )
      continue;
    const direct =
      asks.test(before) ||
      !before.trim() ||
      /(?:[+、/]|和|与|及|或者?|\band|\bor)\s*$/i.test(before) ||
      /^\s*(?:组件|框架|实现|开发|创建|项目|应用|前端|后端|版本|components?\b|app\b|frontend\b|backend\b)/i.test(after);
    if (!direct || (token === "go" && /^\s+(?:to|back|through|ahead)\b/i.test(after))) continue;
    if (!stack) return { ok: false, reason: token === "agral" ? "agral → Angular?" : match[0].trim() };
    const actual = webStacks[stack].version;
    if (match[2] && !(/^\d{4}$/.test(match[2]) && !/[@v]\s*\d{4}/i.test(match[0])) && actual !== match[2] && !actual.startsWith(match[2] + "."))
      return { ok: false, reason: match[0].trim() };
    requested.add(stack);
  }
  // A named but unknown runtime must not silently become a React application.
  const named = text.match(/(?:前端框架|技术栈|后端框架|\b(?:framework|tech stack))\s*(?:[:=]|选用|采用|是|为)\s*([a-z][\w.-]{1,35})/i);
  if (named && !named[1].match(label) && !/^(?:typescript|javascript|js|ts|html|node(?:\.js)?|hono|vite)$/i.test(named[1]))
    return { ok: false, reason: named[1] };
  if (requested.size > 1 && /(?:或(?:者)?|\bor\b)/i.test(text) && /(?:都行|都可以|任选|均可|either|any of)/i.test(text)) {
    const allowed = [...requested].filter((k) => !denied.has(k));
    if (existing && allowed.includes(existing)) return { ok: true, stack: existing, explicit: true };
    if (!existing && allowed.length) return { ok: true, stack: allowed[0], explicit: true };
  }
  if (requested.size > 1) return { ok: false, reason: [...requested].map((k) => webStacks[k].title).join(" + ") };
  const stack = [...requested][0] ?? existing ?? (denied.has("react") ? "vanilla" : "react");
  if (denied.has(stack) || (existing && existing !== stack))
    return { ok: false, reason: existing && existing !== stack ? webStacks[existing].title + " → " + webStacks[stack].title : webStacks[stack].title };
  return { ok: true, stack, explicit: requested.size > 0 || denied.has("react") };
}

export function stackNotice(reason: string, language: string) {
  if (reason === "agral → Angular?")
    return language === "Chinese"
      ? "你说的 agral 是指 Angular 吗？请确认技术栈，当前还没有开始编码。"
      : "Did you mean Angular by agral? Please confirm before starting.";
  const available = Object.values(webStacks)
    .map((p) => p.title)
    .join(", ");
  return language === "Chinese"
    ? "当前预览环境无法满足这项技术要求（" + reason + "）。本次已停止，未替换框架。新项目支持 " + available + "，后端为 Node.js / Hono。"
    : "This preview cannot fulfill the requested stack (" +
        reason +
        "). Stopped without substituting a different framework. New projects support " +
        available +
        " with Node.js / Hono.";
}

// Optional planner extraction covers less formulaic requests. It may only quote
// a technology the user named. It cannot create an adapter or executable code.
export function plannerStack(sources: string[], raw: unknown): Selection | undefined {
  if (typeof raw !== "string" || !/^[a-z][a-z0-9. -]{0,34}$/i.test(raw.trim())) return;
  const value = raw.trim();
  const source = sources.find((s) => s.toLowerCase().includes(value.toLowerCase()));
  if (!source) return;
  const idx = source.toLowerCase().indexOf(value.toLowerCase());
  if (/[a-z0-9_]/i.test(source[idx - 1] ?? "") || /[a-z0-9_]/i.test(source[idx + value.length] ?? "")) return;
  const prefix = source.slice(0, idx);
  if (
    excluded.test(prefix) ||
    /(?:介绍|学习|比较|对比|关于|标题|文案|about|learn|compare)\s*$/i.test(prefix) ||
    /^\s*(?:教程|文档|课程|tutorial|course)/i.test(source.slice(idx + value.length))
  )
    return;
  if (/^(?:html|javascript|typescript|js|ts|css|vite|node(\.js)?|hono)$/i.test(value)) return;
  const choice = selectStack(value);
  return !choice.ok || choice.explicit ? choice : { ok: false, reason: value };
}

export function implementationProfile(stack: WebStack, legacyVue = false) {
  if (legacyVue && stack === "vue")
    return {
      ...webStacks.vue,
      file: "App.tsx",
      rule: "Keep this previous Vue 3 render-function project in place. Use defineComponent, h() and Vue refs. Preserve createApp and the existing main.tsx.",
    };
  return webStacks[stack];
}
