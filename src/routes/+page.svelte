<script lang="ts">
  import { Button, Card, Dialog, Drawer, PageHeader, SegmentedControl, Switch } from "@ja/ui";
  import Editor, { type SlashCommandAction } from "../lib/index";

  const content = JSON.stringify({
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Playground" }] },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "A link: " },
          {
            type: "text",
            text: "example",
            marks: [{ type: "link", attrs: { href: "https://example.com" } }],
          },
          { type: "text", text: " and more text. Type / for commands." },
        ],
      },
    ],
  });

  // Served by the dev server: see `playgroundUploads` in vite.config.ts.
  const uploadUrl = "/playground-upload";

  const slashCommands: SlashCommandAction[] = [
    {
      id: "signature",
      label: "Signature",
      description: "A command added by the app",
      keywords: ["regards"],
      run: ({ editor }) => editor.chain().focus().insertContent("Kind regards").run(),
    },
  ];

  let theme = $state(document.documentElement.getAttribute("data-theme") ?? "light");
  let readonly = $state(false);
  let dialogOpen = $state(false);
  let drawerOpen = $state(false);

  function setTheme(value: string) {
    document.documentElement.setAttribute("data-theme", value);
  }
</script>

<PageHeader title="@ja/editor" description="Playground. Not part of the published package.">
  {#snippet actions()}
    <Switch bind:checked={readonly} label="Read only" />
    <SegmentedControl
      aria-label="Theme"
      size="sm"
      options={[
        { value: "light", label: "Light" },
        { value: "dark", label: "Dark" },
      ]}
      bind:value={theme}
      onchange={setTheme}
    />
    <Button size="sm" onclick={() => (dialogOpen = true)}>In a dialog</Button>
    <Button size="sm" onclick={() => (drawerOpen = true)}>In a drawer</Button>
  {/snippet}
</PageHeader>

<Card>
  {#key readonly}
    <Editor
      initialValue={content}
      {readonly}
      {uploadUrl}
      {slashCommands}
      aria-label="Document"
    />
  {/key}
</Card>

<Dialog bind:open={dialogOpen} title="Editor in a dialog">
  <Editor initialValue={content} {uploadUrl} aria-label="Dialog document" />
</Dialog>

<Drawer bind:open={drawerOpen} title="Editor in a drawer" size="lg">
  <Editor initialValue={content} {uploadUrl} aria-label="Drawer document" />
</Drawer>
