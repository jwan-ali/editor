<script lang="ts">
  import "@ja/ui/tokens.css";
  import { Toaster } from "@ja/ui";

  let { children } = $props();
</script>

<svelte:head>
  <link rel="icon" href="/favicon.svg" />
</svelte:head>

<main class="page">
  {@render children()}
</main>
<Toaster />

<style>
  :global(body) {
    margin: 0;
    background: var(--color-background);
    color: var(--color-text);
    font-family: var(--font-sans);
  }
  .page {
    max-width: 1100px;
    margin: 0 auto;
    padding: var(--space-6) var(--space-4) calc(var(--space-8) * 2);
  }
</style>
