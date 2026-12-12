/** Small active-filter badge shared by the list toolbars. */
export function FilterCount({ count }: { count: number }) {
  if (count <= 0) {
    return null;
  }

  return <span className="font-mono text-[10px] tabular-nums text-primary">{count}</span>;
}
