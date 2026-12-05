// Vue single-file components at /npm/, compiled by the real @vue/compiler-sfc against the repository's real `vue`
// linked into a temp workspace, the served modules run by Node and rendered by Vue's server renderer: `<script setup
// lang="ts">`, a scoped style and a component importing another; a compile error's file, line and column; a cell's
// import at its latest version, loaded anew only once a file it reaches changed; the compiler matching the installed Vue.
import { mkdir, realpath, symlink, utimes, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname } from "node:path";

import { withWorkspace } from "@jsnb/test-tools/workspace";
import type { Workspace } from "@jsnb/test-tools/workspace";
import { describe, expect, it } from "vitest";

import { npmPage } from "../../fixtures/npmPage.js";
import { body, modulesOf } from "../../fixtures/npmSplit.js";
import { writeFiles } from "../../fixtures/packages.js";
import { compilerFor } from "./vueFile.js";

const vueFolder = dirname(
  createRequire(new URL("../../../../ui/package.json", import.meta.url)).resolve(
    "vue/package.json",
  ),
);

const components = {
  "components/Counter.vue": `<script setup lang="ts">
import { ref } from "vue";
import Label from "./Label.vue";

const props = defineProps<{ start?: number }>();
const count = ref<number>(props.start ?? 0);
</script>

<template>
  <button class="count" @click="count++">{{ count }}</button>
  <Label text="clicks" />
</template>

<style scoped>
.count { color: rebeccapurple; }
</style>
`,
  "components/Label.vue": `<script lang="ts">
export default { props: { text: { type: String, required: true } } };
</script>

<template><span>{{ text.toUpperCase() }}</span></template>
`,
};

async function withVue(ws: Workspace): Promise<void> {
  await mkdir(ws.path("node_modules"), { recursive: true });
  await symlink(vueFolder, ws.path("node_modules/vue"));
}

type Rendered = { renderToString: (app: unknown) => Promise<string> };
type Vue = { createSSRApp: (component: unknown, props?: unknown) => unknown };

describe("a .vue file", () => {
  it("is a component: script setup with TypeScript, a scoped style, another component it imports, one Vue", async () => {
    await withWorkspace(async (ws) => {
      await withVue(ws);
      await writeFiles(ws, components);
      const modules = await modulesOf(ws);
      const counter = body(await modules.get(".%2Fcomponents%2FCounter.vue"));
      expect(counter).toContain('from "/npm/vue"');
      expect(counter).toMatch(/from "\/npm\/\.%2Fcomponents%2FLabel\.vue\?v=[0-9a-f]{16}"/);
      expect(counter).toMatch(/\.count\[data-v-[0-9a-f]{8}\] \{ color: rebeccapurple;/);
      expect(counter).not.toContain("<number>");
      const page = npmPage(modules.npm, ws.path("page"));
      const { default: Counter } = await page.load("/npm/.%2Fcomponents%2FCounter.vue");
      const vue = (await page.load("/npm/vue")) as Vue;
      const renderer = (await page.load("/npm/vue/server-renderer")) as Rendered;
      const html = await renderer.renderToString(vue.createSSRApp(Counter, { start: 4 }));
      expect(html).toMatch(
        /<button class="count" data-v-[0-9a-f]{8}>4<\/button><span data-v-[0-9a-f]{8}>CLICKS<\/span>/,
      );
      expect(page.fetched().filter((url) => /^\/npm\/(?:_\/[0-9a-f]+\/)?vue$/.test(url))).toEqual([
        "/npm/vue",
      ]);
    });
  });

  it("that does not compile fails with the file, line and column; what is not supported is named", async () => {
    await withWorkspace(async (ws) => {
      await withVue(ws);
      await writeFiles(ws, {
        "Broken.vue": `<script setup>
const a = 1;
</script>

<template>
  <p>{{ a + }}</p>
</template>
`,
        "Typed.vue": `<script setup lang="ts">
const a: number = 1;
const b = (;
</script>
`,
        "Sassy.vue": `<template><p>hi</p></template>

<style lang="scss">
$c: red;
</style>
`,
      });
      const modules = await modulesOf(ws);
      const reason = async (file: string): Promise<string> => {
        const answer = await modules.get(`.%2F${file}`);
        if (answer.ok) throw new Error(`${file} compiled`);
        return answer.error?.message ?? "";
      };
      expect(await reason("Broken.vue")).toContain(
        "./Broken.vue: Broken.vue:6:9: Error parsing JavaScript expression: Unexpected token.",
      );
      expect(await reason("Typed.vue")).toMatch(/Typed\.vue:3:1\d: Unexpected token/);
      expect(await reason("Sassy.vue")).toContain(
        'Sassy.vue:3:1: <style lang="scss"> is not supported: write plain CSS',
      );
    });
  });

  it("imported by a cell is its latest version, the same while nothing it reaches changed", async () => {
    await withWorkspace(async (ws) => {
      await withVue(ws);
      await writeFiles(ws, components);
      const modules = await modulesOf(ws);
      const latest = async (): Promise<string> => {
        const answer = await modules.npm(
          ".%2Fcomponents%2FCounter.vue",
          new AbortController().signal,
          {
            latest: true,
          },
        );
        const text = body(answer);
        expect(text).toContain("export * from");
        expect(text).toContain("export { default } from");
        return /\?v=([0-9a-f]{16})/.exec(text)?.[1] ?? "";
      };
      const first = await latest();
      expect(await latest()).toBe(first);
      const label = ws.path("components/Label.vue");
      await writeFile(
        label,
        components["components/Label.vue"].replace("toUpperCase", "toLowerCase"),
      );
      const later = new Date(Date.now() + 5000);
      await utimes(label, later, later);
      const second = await latest();
      expect(second).not.toBe(first);
      expect(body(await modules.get(".%2Fcomponents%2FLabel.vue"))).toContain("toLowerCase");
    });
  });
});

describe("the compiler", () => {
  it("is the one the workspace's Vue depends on, else the daemon's own; Vue 2 is refused", async () => {
    await withWorkspace(async (ws) => {
      const own = createRequire(import.meta.url).resolve("@vue/compiler-sfc");
      expect(await compilerFor(ws.dir)).toBe(own);
      await writeFiles(ws, {
        "node_modules/vue/package.json": '{"name":"vue","version":"3.9.9"}\n',
        "node_modules/@vue/compiler-sfc/package.json":
          '{"name":"@vue/compiler-sfc","version":"3.9.9","main":"index.js"}\n',
        "node_modules/@vue/compiler-sfc/index.js": `const real = require(${JSON.stringify(own)});\nmodule.exports = { ...real, compileStyle: (options) => real.compileStyle({ ...options, source: "/* workspace compiler */" + options.source }) };\n`,
        "app/Thing.vue": "<template><p>x</p></template>\n<style>p { margin: 0; }</style>\n",
      });
      const workspaces = ws.path("node_modules/@vue/compiler-sfc/index.js");
      expect(await compilerFor(ws.path("app"))).toBe(await realpath(workspaces));
      const modules = await modulesOf(ws);
      expect(body(await modules.get(".%2Fapp%2FThing.vue"))).toContain("/* workspace compiler */");
      await writeFiles(ws, {
        "old/node_modules/vue/package.json": '{"name":"vue","version":"2.7.16"}\n',
      });
      await expect(compilerFor(ws.path("old"))).rejects.toThrow(
        "the workspace has Vue 2.7.16; single-file components compile for Vue 3 only",
      );
    });
  });
});
