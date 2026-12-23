// The mod runs with no Node and no DOM (tsconfig `types: []`, `lib: ES2023`). The engine contracts
// that the hub contracts import types from name AbortSignal in a type (engine/contracts/provider.ts);
// the mod never uses it, so a bare interface is enough. No value is declared.
interface AbortSignal {
  readonly aborted: boolean;
}
