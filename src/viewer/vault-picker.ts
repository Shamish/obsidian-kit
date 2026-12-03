export function renderVaultOptions(
  vaultSelect: HTMLSelectElement,
  vaults: { alias: string; name: string }[],
  selectedAlias?: string | null,
): string {
  const document = vaultSelect.ownerDocument;
  vaultSelect.replaceChildren();
  const selected = vaults.find(v => v.alias === selectedAlias)?.alias ?? "";
  if (!selected) {
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.disabled = true;
    placeholder.textContent = vaults.length ? "Выберите хранилище" : "Нет хранилищ";
    vaultSelect.append(placeholder);
  }
  for (const v of vaults) {
    const opt = document.createElement("option");
    opt.value = v.alias;
    opt.textContent = v.alias + " (" + v.name + ")";
    vaultSelect.append(opt);
  }
  vaultSelect.disabled = !vaults.length;
  vaultSelect.value = selected;
  return selected;
}
