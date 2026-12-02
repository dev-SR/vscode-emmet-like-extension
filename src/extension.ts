import * as vscode from "vscode";
import { promptFenceLang, fenceTransform } from "./fenceWizard";
import { promptMarkWrap } from "./markWizard";
import {
  BUILTIN_PRESETS,
  parseUserPreset,
  type UserPresetConfig,
  type WrapPreset,
} from "./presets";
import {
  createWrapStatusBar,
  updateWrapStatusBar,
  WrapCodeActionProvider,
} from "./selectionUi";
import {
  getSortMode,
  loadUsage,
  presetKey,
  recentKeys,
  recordUsage,
  RECENT_LIMIT,
  sortByUsage,
} from "./usage";
import { requireSelections, wrapSelections, wrapSelectionsWith } from "./wrap";

const CUSTOM_MARK_ID = "__custom_mark__";
const CUSTOM_FENCE_ID = "__custom_fence__";

const BROWSE_NATIVE = "__browse_native__";
const BROWSE_MARK = "__browse_mark__";
const BROWSE_ALL = "__browse_all__";

type PickItem = vscode.QuickPickItem & {
  kind?: vscode.QuickPickItemKind;
  preset?: WrapPreset;
  special?: typeof CUSTOM_MARK_ID | typeof CUSTOM_FENCE_ID;
  browse?: typeof BROWSE_NATIVE | typeof BROWSE_MARK | typeof BROWSE_ALL;
  usageKey?: string;
};

type PresetFilter = "all" | "native" | "mark";

function loadUserPresets(): WrapPreset[] {
  const raw = vscode.workspace
    .getConfiguration("wrapSelection")
    .get<UserPresetConfig[]>("presets", []);

  const out: WrapPreset[] = [];
  for (const item of raw) {
    if (!item || typeof item.label !== "string") {
      continue;
    }
    const parsed = parseUserPreset(item);
    if (parsed) {
      out.push(parsed);
    }
  }
  return out;
}

function wizardItems(filter: PresetFilter = "all"): PickItem[] {
  const items: PickItem[] = [];
  if (filter === "all" || filter === "native") {
    items.push({
      label: "Custom Code Fence…",
      description: "Ask for language, then wrap with ```lang",
      detail: "Wizard",
      special: CUSTOM_FENCE_ID,
      usageKey: CUSTOM_FENCE_ID,
    });
  }
  if (filter === "all" || filter === "mark") {
    items.push({
      label: "Custom Mark…",
      description: "Pick type, color, brackets",
      detail: "Wizard",
      special: CUSTOM_MARK_ID,
      usageKey: CUSTOM_MARK_ID,
    });
  }
  return items;
}

function isNativeDetail(detail?: string): boolean {
  if (!detail) {
    return true;
  }
  if (detail.startsWith("Mark")) {
    return false;
  }
  return (
    detail === "Markdown" ||
    detail === "HTML" ||
    detail === "Combo" ||
    detail === "Code fence" ||
    detail === "User" ||
    detail === "Wizard"
  );
}

function isMarkDetail(detail?: string): boolean {
  return !!detail && (detail === "Wizard" || detail.startsWith("Mark"));
}

function buildPresetItems(filter: PresetFilter = "all"): PickItem[] {
  const items: PickItem[] = [];

  for (const preset of BUILTIN_PRESETS) {
    if (filter === "native" && !isNativeDetail(preset.detail)) {
      continue;
    }
    if (filter === "mark" && !isMarkDetail(preset.detail)) {
      continue;
    }
    items.push({
      label: preset.label,
      description: preset.description,
      detail: preset.detail,
      preset,
      usageKey: presetKey(preset.label, preset.detail),
    });
  }

  for (const preset of loadUserPresets()) {
    if (filter === "native" && !isNativeDetail(preset.detail)) {
      continue;
    }
    if (filter === "mark" && !isMarkDetail(preset.detail)) {
      continue;
    }
    items.push({
      label: preset.label,
      description: preset.description,
      detail: preset.detail,
      preset,
      usageKey: presetKey(preset.label, preset.detail),
    });
  }

  return items;
}

function separator(label: string): PickItem {
  return {
    label,
    kind: vscode.QuickPickItemKind.Separator,
  };
}

/** Resolve recent PickItems from full (unfiltered) preset list. */
function buildRecentPickItems(
  context: vscode.ExtensionContext,
  filter: PresetFilter = "all"
): PickItem[] {
  const stats = loadUsage(context);
  const keys = recentKeys(stats, RECENT_LIMIT);
  if (keys.length === 0) {
    return [];
  }

  const byKey = new Map<string, PickItem>();
  for (const item of buildPresetItems("all")) {
    if (item.usageKey) {
      byKey.set(item.usageKey, item);
    }
  }
  // Wizards can also be recent
  for (const item of wizardItems("all")) {
    if (item.usageKey) {
      byKey.set(item.usageKey, item);
    }
  }

  const recent: PickItem[] = [];
  for (const key of keys) {
    const item = byKey.get(key);
    if (!item) {
      continue;
    }
    if (filter === "native" && item.preset && !isNativeDetail(item.preset.detail)) {
      continue;
    }
    if (filter === "mark" && item.preset && !isMarkDetail(item.preset.detail)) {
      continue;
    }
    if (filter === "native" && item.special === CUSTOM_MARK_ID) {
      continue;
    }
    if (filter === "mark" && item.special === CUSTOM_FENCE_ID) {
      continue;
    }
    recent.push(item);
  }
  return recent;
}

function buildPickItems(
  context: vscode.ExtensionContext,
  filter: PresetFilter = "all"
): PickItem[] {
  const presets = buildPresetItems(filter);
  const wizards = wizardItems(filter);
  const mode = getSortMode();
  const stats = loadUsage(context);

  // Always pin recently used at the top of the first view.
  const keyed = presets
    .filter((p): p is PickItem & { usageKey: string } => !!p.usageKey)
    .map((p) => ({ ...p, key: p.usageKey }));

  const sorted = sortByUsage(
    keyed,
    stats,
    RECENT_LIMIT,
    mode === "recentThenFrequent" ? 8 : 0,
    mode === "recentThenFrequent"
  );

  const out: PickItem[] = [];
  let lastSection: "recent" | "frequent" | "all" | undefined;
  let hasPinned = false;

  for (const { section, item } of sorted) {
    if (section !== lastSection) {
      if (section === "recent") {
        out.push(separator("Recently used"));
        hasPinned = true;
      } else if (section === "frequent") {
        out.push(separator("Frequently used"));
        hasPinned = true;
      } else if (section === "all" && hasPinned) {
        out.push(separator("All presets"));
      }
      lastSection = section;
    }
    out.push(item);
  }

  if (wizards.length > 0) {
    out.push(separator("Wizards"));
    out.push(...wizards);
  }
  return out;
}

async function applyPicked(
  context: vscode.ExtensionContext,
  ctx: { editor: vscode.TextEditor; selections: vscode.Selection[] },
  picked: PickItem
): Promise<void> {
  if (picked.special === CUSTOM_FENCE_ID) {
    const lang = await promptFenceLang();
    if (lang === undefined) {
      return;
    }
    await wrapSelectionsWith(
      ctx.editor,
      ctx.selections,
      fenceTransform(lang.trim() === "" ? undefined : lang.trim())
    );
    if (picked.usageKey) {
      await recordUsage(context, picked.usageKey);
    }
    return;
  }

  if (picked.special === CUSTOM_MARK_ID) {
    const wrap = await promptMarkWrap();
    if (!wrap) {
      return;
    }
    await wrapSelections(ctx.editor, ctx.selections, wrap.before, wrap.after);
    if (picked.usageKey) {
      await recordUsage(context, picked.usageKey);
    }
    return;
  }

  if (picked.preset) {
    if (picked.preset.detail === "Code fence") {
      const langMatch = /^Code fence · (.+)$/.exec(picked.preset.label);
      const langLabel = langMatch?.[1];
      const lang =
        !langLabel || langLabel === "(plain)" ? undefined : langLabel;
      await wrapSelectionsWith(
        ctx.editor,
        ctx.selections,
        fenceTransform(lang)
      );
    } else {
      await wrapSelections(
        ctx.editor,
        ctx.selections,
        picked.preset.before,
        picked.preset.after
      );
    }
    if (picked.usageKey) {
      await recordUsage(context, picked.usageKey);
    }
  }
}

async function showPresetPicker(
  context: vscode.ExtensionContext,
  filter: PresetFilter,
  title: string
): Promise<void> {
  const ctx = await requireSelections();
  if (!ctx) {
    return;
  }

  const picked = await vscode.window.showQuickPick(
    buildPickItems(context, filter),
    {
      title,
      placeHolder: "Search presets (Bold, Mark · circle · warning…)",
      matchOnDescription: true,
      matchOnDetail: true,
    }
  );

  if (!picked || picked.kind === vscode.QuickPickItemKind.Separator) {
    return;
  }

  await applyPicked(context, ctx, picked);
}

async function wrapSelectionCommand(
  context: vscode.ExtensionContext
): Promise<void> {
  await showPresetPicker(context, "all", "Wrap Selection");
}

async function wrapMenuCommand(
  context: vscode.ExtensionContext
): Promise<void> {
  const ctx = await requireSelections();
  if (!ctx) {
    return;
  }

  // First view: recently used (always on top), then browse shortcuts.
  const recent = buildRecentPickItems(context, "all");
  const items: PickItem[] = [];

  if (recent.length > 0) {
    items.push(separator("Recently used"));
    items.push(...recent);
  }

  items.push(separator("Browse"));
  items.push(
    {
      label: "Markdown / HTML…",
      description: "Bold, underline, combos, fences, <mark>",
      detail: "Native formats",
      browse: BROWSE_NATIVE,
    },
    {
      label: "Custom Mark…",
      description: '<Mark type="…" color="…">',
      detail: "MDX component wizard",
      browse: BROWSE_MARK,
    },
    {
      label: "All presets…",
      description: "Full searchable list (recent on top)",
      detail: "Everything",
      browse: BROWSE_ALL,
    }
  );

  const choice = await vscode.window.showQuickPick(items, {
    title: "Wrap Selection",
    placeHolder:
      recent.length > 0
        ? "Pick a recent wrap, or browse…"
        : "Browse Markdown/HTML or Mark…",
    matchOnDescription: true,
    matchOnDetail: true,
  });

  if (!choice || choice.kind === vscode.QuickPickItemKind.Separator) {
    return;
  }

  if (choice.browse === BROWSE_MARK) {
    const wrap = await promptMarkWrap();
    if (!wrap) {
      return;
    }
    await wrapSelections(ctx.editor, ctx.selections, wrap.before, wrap.after);
    await recordUsage(context, CUSTOM_MARK_ID);
    return;
  }

  if (choice.browse === BROWSE_NATIVE) {
    await showPresetPicker(context, "native", "Wrap — Markdown / HTML");
    return;
  }

  if (choice.browse === BROWSE_ALL) {
    await showPresetPicker(context, "all", "Wrap Selection");
    return;
  }

  // Recent preset / wizard chosen directly from first view.
  await applyPicked(context, ctx, choice);
}

async function wrapMarkCommand(
  context: vscode.ExtensionContext
): Promise<void> {
  const ctx = await requireSelections();
  if (!ctx) {
    return;
  }

  const wrap = await promptMarkWrap();
  if (!wrap) {
    return;
  }

  await wrapSelections(ctx.editor, ctx.selections, wrap.before, wrap.after);
  await recordUsage(context, CUSTOM_MARK_ID);
}

function configEnabled(key: string, fallback: boolean): boolean {
  return vscode.workspace
    .getConfiguration("wrapSelection")
    .get<boolean>(key, fallback);
}

export function activate(context: vscode.ExtensionContext): void {
  const statusBar = createWrapStatusBar("wrapSelection.wrapMenu");
  const refreshStatus = () =>
    updateWrapStatusBar(statusBar, configEnabled("showStatusBar", true));

  refreshStatus();

  context.subscriptions.push(
    statusBar,
    vscode.commands.registerCommand("wrapSelection.wrap", () => {
      void wrapSelectionCommand(context);
    }),
    vscode.commands.registerCommand("wrapSelection.wrapMark", () => {
      void wrapMarkCommand(context);
    }),
    vscode.commands.registerCommand("wrapSelection.wrapMenu", () => {
      void wrapMenuCommand(context);
    }),
    vscode.window.onDidChangeActiveTextEditor(() => refreshStatus()),
    vscode.window.onDidChangeTextEditorSelection((e) => {
      if (e.textEditor === vscode.window.activeTextEditor) {
        refreshStatus();
      }
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("wrapSelection.showStatusBar")) {
        refreshStatus();
      }
    })
  );

  if (configEnabled("showCodeActions", true)) {
    context.subscriptions.push(
      vscode.languages.registerCodeActionsProvider(
        [{ language: "markdown" }, { language: "mdx" }],
        new WrapCodeActionProvider(),
        {
          providedCodeActionKinds:
            WrapCodeActionProvider.providedCodeActionKinds,
        }
      )
    );
  }
}

export function deactivate(): void {}
