import * as vscode from 'vscode';
import { OllamaClient } from '../ollamaClient';

export class OllamaAutocompleteProvider implements vscode.InlineCompletionItemProvider {
    private debounceTimer: NodeJS.Timeout | undefined;
    public enabled = false;

    constructor(
        private ollamaClient: OllamaClient,
        private fimModel = 'qwen3.5:4b'
    ) { }

    public toggle(): boolean {
        this.enabled = !this.enabled;
        if (!this.enabled && this.debounceTimer) {
            clearTimeout(this.debounceTimer);
        }
        return this.enabled;
    }

    async provideInlineCompletionItems(
        document: vscode.TextDocument,
        position: vscode.Position,
        _context: vscode.InlineCompletionContext,
        token: vscode.CancellationToken
    ): Promise<vscode.InlineCompletionItem[] | undefined> {
        if (!this.enabled) {
            return undefined;
        }

        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
        }

        return new Promise((resolve) => {
            this.debounceTimer = setTimeout(async () => {
                if (token.isCancellationRequested) {
                    return resolve(undefined);
                }

                const startLine = Math.max(0, position.line - 50);
                const endLine = Math.min(document.lineCount - 1, position.line + 20);

                const prefix = document.getText(
                    new vscode.Range(new vscode.Position(startLine, 0), position)
                );
                const suffix = document.getText(
                    new vscode.Range(
                        position,
                        new vscode.Position(endLine, document.lineAt(endLine).text.length)
                    )
                );

                if (!prefix.trim()) {
                    return resolve(undefined);
                }

                const abortController = new AbortController();
                token.onCancellationRequested(() => abortController.abort());

                try {
                    // // const completion = await this.ollamaClient.generateFim(
                    // //     prefix,
                    // //     suffix,
                    // //     this.fimModel,
                    // //     abortController.signal
                    // // );

                    // // if (!completion || token.isCancellationRequested) {
                    // //     return resolve(undefined);
                    // // }

                    // resolve([
                    //     new vscode.InlineCompletionItem(
                    //         completion,
                    //         new vscode.Range(position, position)
                    //     ),
                    // ]);
                } catch (err: any) {
                    if (err?.name !== 'AbortError') {
                        console.error('Autocomplete error:', err);
                    }
                    resolve(undefined);
                }
            }, 300);
        });
    }
}