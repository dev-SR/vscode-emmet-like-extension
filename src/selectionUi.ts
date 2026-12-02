import * as vscode from "vscode";

const MD_LANGS = new Set(["markdown", "mdx"]);

export function isMarkdownish(languageId: string): boolean {
  return MD_LANGS.has(languageId);
}

export function editorHasNonEmptySelection(
  editor: vscode.TextEditor | undefined
): editor is vscode.TextEditor {
  if (!editor) {
    return false;
  }
  return editor.selections.some((s) => !s.isEmpty);
}

export function shouldShowSelectionChrome(
  editor: vscode.TextEditor | undefined
): boolean {
  if (!editorHasNonEmptySelection(editor)) {
    return false;
  }
  return isMarkdownish(editor.document.languageId);
}

/** Status bar item: visible when md/mdx has a non-empty selection. */
export function createWrapStatusBar(
  commandId: string
): vscode.StatusBarItem {
  const item = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    100
  );
  item.command = commandId;
  item.text = "$(symbol-key) Wrap ▾";
  item.tooltip = "Wrap selection (Markdown / HTML / Mark)";
  item.name = "Wrap Selection";
  return item;
}

export function updateWrapStatusBar(
  item: vscode.StatusBarItem,
  enabled: boolean
): void {
  if (!enabled) {
    item.hide();
    return;
  }
  if (shouldShowSelectionChrome(vscode.window.activeTextEditor)) {
    item.show();
  } else {
    item.hide();
  }
}

export class WrapCodeActionProvider implements vscode.CodeActionProvider {
  static readonly providedCodeActionKinds = [
    vscode.CodeActionKind.RefactorRewrite,
  ];

  provideCodeActions(
    document: vscode.TextDocument,
    range: vscode.Range | vscode.Selection
  ): vscode.CodeAction[] | undefined {
    if (!isMarkdownish(document.languageId)) {
      return undefined;
    }
    if (range.isEmpty) {
      return undefined;
    }

    const wrap = new vscode.CodeAction(
      "Wrap Selection…",
      vscode.CodeActionKind.RefactorRewrite
    );
    wrap.command = {
      command: "wrapSelection.wrap",
      title: "Wrap Selection…",
    };

    const wrapMark = new vscode.CodeAction(
      "Wrap with Mark…",
      vscode.CodeActionKind.RefactorRewrite
    );
    wrapMark.command = {
      command: "wrapSelection.wrapMark",
      title: "Wrap with Mark…",
    };

    const menu = new vscode.CodeAction(
      "Wrap ▾ (Markdown / HTML / Mark)…",
      vscode.CodeActionKind.RefactorRewrite
    );
    menu.command = {
      command: "wrapSelection.wrapMenu",
      title: "Wrap ▾",
    };

    return [menu, wrap, wrapMark];
  }
}
