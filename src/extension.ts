import * as vscode from 'vscode';
import { OllamaSidebarProvider } from './ui/sidebarProvider';
import { OllamaClient } from './ollamaClient';
import { OllamaAutocompleteProvider } from './coding/autocompleteProvider';


export function activate(context: vscode.ExtensionContext) {
    const provider = new OllamaSidebarProvider(context);
    const autocompleteClient = new OllamaClient();
    const autocompleteProvider = new OllamaAutocompleteProvider(
        autocompleteClient,
        'qwen3.5:4b'
    );

    const statusBarItem = vscode.window.createStatusBarItem(
        vscode.StatusBarAlignment.Right,
        100
    );
    statusBarItem.command = 'ollamaAgent.toggleAutocomplete';

    const updateStatusBar = (enabled: boolean) => {
        statusBarItem.text = enabled
            ? '$(sparkle) Ollama FIM: On'
            : '$(circle-slash) Ollama FIM: Off';
        statusBarItem.tooltip = 'Click to toggle Ollama inline autocomplete';
    };

    context.subscriptions.push(
        statusBarItem,

        vscode.window.registerWebviewViewProvider(OllamaSidebarProvider.viewType, provider, {
            webviewOptions: { retainContextWhenHidden: true },
        }),

        vscode.languages.registerInlineCompletionItemProvider(
            { pattern: '**' },
            autocompleteProvider
        ),

        vscode.commands.registerCommand('ollamaAgent.toggleAutocomplete', () => {
            const isEnabled = autocompleteProvider.toggle();
            updateStatusBar(isEnabled);
            vscode.window.setStatusBarMessage(
                `Ollama Autocomplete ${isEnabled ? 'enabled' : 'disabled'}`,
                2500
            );
        }),

        vscode.commands.registerCommand('ollamaAgent.newSession', () => {
            vscode.commands.executeCommand('workbench.view.extension.ollama-agent-container');
        }),

        vscode.commands.registerCommand('ollamaAgent.sendSelection', () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor || editor.selection.isEmpty) {
                vscode.window.showWarningMessage('Select code in the editor first.');
                return;
            }
            const rel = vscode.workspace.asRelativePath(editor.document.uri, false);
            const code = editor.document.getText(editor.selection);
            provider.injectPrompt(`Explain or improve this selection from ${rel}:\n\n\`\`\`\n${code}\n\`\`\``);
        })
    );
}

export function deactivate() { }