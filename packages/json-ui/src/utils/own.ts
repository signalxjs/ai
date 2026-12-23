/**
 * `table[key]` for a key that comes from a spec: an own property or
 * `undefined`. A plain lookup also finds what every object inherits
 * (`constructor`, `toString`), and a spec must reach only what was registered.
 */
export function own<T>(table: Readonly<Record<string, T>>, key: string): T | undefined {
    return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}
