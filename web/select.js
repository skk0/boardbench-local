"use strict";
// Themed dropdowns. A native <select> pops up the system menu, which ignores the page colours
// (a light macOS menu over a dark window). Each <select> gets a button and a menu drawn by the
// page; the <select> stays in place, hidden, and keeps owning the value, so the rest of the code
// reads and writes it exactly as before. An <input data-suggest="listId"> gets the same menu
// filled from a <datalist>, for fields that take a free value with common presets (baud rate).
(() => {
  const valueProp = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
  const indexProp = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "selectedIndex");
  let menu = null; // { anchor, items, active, pick, node }
  let serial = 0;

  function close(refocus = false) {
    if (!menu) return;
    const { anchor, node } = menu;
    menu = null;
    node.remove();
    anchor.setAttribute("aria-expanded", "false");
    anchor.removeAttribute("aria-activedescendant");
    if (refocus) anchor.focus();
  }

  function highlight(index) {
    if (!menu) return;
    const { items, node, anchor } = menu;
    const usable = items.map((item, i) => (item.disabled ? -1 : i)).filter((i) => i >= 0);
    if (!usable.length) return;
    if (!usable.includes(index)) index = usable[0];
    menu.active = index;
    node.querySelectorAll(".sel-opt").forEach((row, i) => row.classList.toggle("active", i === index));
    const row = node.children[index];
    anchor.setAttribute("aria-activedescendant", row.id);
    row.scrollIntoView({ block: "nearest" });
  }

  function place() {
    if (!menu) return;
    const { anchor, node } = menu;
    const box = anchor.getBoundingClientRect();
    node.style.minWidth = box.width + "px";
    const below = innerHeight - box.bottom - 10, above = box.top - 10;
    const up = below < 180 && above > below;
    node.style.maxHeight = Math.min(320, up ? above : below) + "px";
    node.style.left = Math.max(8, Math.min(box.left, innerWidth - node.offsetWidth - 8)) + "px";
    node.style.top = (up ? box.top - node.offsetHeight - 4 : box.bottom + 4) + "px";
  }

  function open(anchor, items, pick) {
    close();
    const node = document.createElement("div");
    node.className = "sel-menu";
    node.setAttribute("role", "listbox");
    node.id = "sel-menu-" + ++serial;
    items.forEach((item, i) => {
      const row = document.createElement("div");
      row.className = "sel-opt";
      row.id = node.id + "-" + i;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(item.selected));
      if (item.disabled) row.setAttribute("aria-disabled", "true");
      row.textContent = item.text;
      row.onpointerdown = (e) => e.preventDefault(); // keep focus on the field
      row.onclick = () => !item.disabled && choose(i);
      row.onpointermove = () => menu?.active !== i && !item.disabled && highlight(i);
      node.append(row);
    });
    // A modal dialog sits in the top layer; a menu outside it would be drawn underneath.
    (anchor.closest("dialog") || document.body).append(node);
    anchor.setAttribute("aria-expanded", "true");
    anchor.setAttribute("aria-controls", node.id);
    menu = { anchor, items, pick, node, active: -1 };
    place();
    highlight(Math.max(0, items.findIndex((item) => item.selected)));
  }

  function choose(index) {
    const { pick } = menu;
    close(true);
    pick(index);
  }

  function keys(e, anchor, items, pick, opens = true) {
    if (e.isComposing) return;
    const shown = menu?.anchor === anchor;
    if (e.key === "Escape" && shown) {
      e.preventDefault();
      close(true);
    } else if (e.key === "Tab") {
      close();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!shown) return open(anchor, items(), pick);
      const step = e.key === "ArrowDown" ? 1 : -1;
      let next = menu.active;
      do next = Math.max(0, Math.min(menu.items.length - 1, next + step));
      while (menu.items[next].disabled && next > 0 && next < menu.items.length - 1);
      highlight(next);
    } else if ((e.key === "Enter" || (e.key === " " && opens)) && (shown || opens)) {
      e.preventDefault();
      if (shown) menu.active >= 0 && choose(menu.active);
      else open(anchor, items(), pick);
    }
  }

  // ---- <select>
  function sync(select) {
    const button = select._themed;
    if (!button) return;
    const text = select.selectedOptions[0]?.textContent ?? "";
    if (button.firstChild.textContent !== text) button.firstChild.textContent = text;
    button.disabled = select.disabled;
    button.hidden = select.hidden;
  }

  function enhance(select) {
    if (select._themed || select.multiple || select.size > 1) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "sel";
    button.setAttribute("role", "combobox");
    button.setAttribute("aria-haspopup", "listbox");
    button.setAttribute("aria-expanded", "false");
    button.append(document.createElement("span"));
    if (select.id) {
      button.id = select.id + "-sel";
      button.dataset.for = select.id;
      document.querySelectorAll('label[for="' + select.id + '"]').forEach((l) => (l.htmlFor = button.id));
    }
    const name = select.getAttribute("aria-label");
    if (name) button.setAttribute("aria-label", name);
    select._themed = button;
    select.classList.add("sel-native");
    select.before(button);
    const items = () => [...select.options].map((o) => ({ text: o.textContent, selected: o.selected, disabled: o.disabled }));
    const pick = (index) => {
      if (index === indexProp.get.call(select)) return;
      indexProp.set.call(select, index);
      sync(select);
      select.dispatchEvent(new Event("input", { bubbles: true }));
      select.dispatchEvent(new Event("change", { bubbles: true }));
    };
    button.onclick = () => (menu?.anchor === button ? close() : open(button, items(), pick));
    button.onkeydown = (e) => keys(e, button, items, pick);
    // Code elsewhere sets .value / .selectedIndex directly; keep the button text in step.
    for (const [key, prop] of [["value", valueProp], ["selectedIndex", indexProp]])
      Object.defineProperty(select, key, {
        configurable: true,
        get() { return prop.get.call(this); },
        set(v) { prop.set.call(this, v); sync(this); },
      });
    select.focus = () => button.focus();
    new MutationObserver((records) => {
      // New options while the menu is open: the list it shows is stale.
      if (menu?.anchor === button && records.some((r) => r.type !== "attributes")) close();
      sync(select);
    }).observe(select, {
      childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ["disabled", "hidden", "label"],
    });
    sync(select);
  }

  // ---- <input data-suggest="datalistId">: free value, menu of common ones
  function suggest(input) {
    if (input._themed) return;
    const list = document.getElementById(input.dataset.suggest);
    if (!list) return;
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "sel-toggle";
    toggle.tabIndex = -1;
    toggle.setAttribute("aria-label", "常用值");
    input._themed = toggle;
    input.after(toggle);
    input.parentElement.classList.add("has-suggest");
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-expanded", "false");
    const items = () => [...list.options].map((o) => ({ text: o.value, selected: o.value === input.value, disabled: false }));
    const pick = (index) => {
      input.value = list.options[index].value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    };
    toggle.onpointerdown = (e) => e.preventDefault();
    toggle.onclick = () => {
      if (input.disabled) return;
      if (menu?.anchor === input) close();
      else {
        input.focus();
        open(input, items(), pick);
      }
    };
    input.addEventListener("keydown", (e) => keys(e, input, items, pick, false));
    input.addEventListener("blur", () => menu?.anchor === input && close());
    new MutationObserver(() => (toggle.disabled = input.disabled)).observe(input, { attributes: true, attributeFilter: ["disabled"] });
  }

  function scan(root) {
    if (root.nodeType !== 1) return;
    if (root.matches("select")) enhance(root);
    else if (root.matches("input[data-suggest]")) suggest(root);
    root.querySelectorAll("select").forEach(enhance);
    root.querySelectorAll("input[data-suggest]").forEach(suggest);
  }
  scan(document.body);
  new MutationObserver((records) => records.forEach((r) => r.addedNodes.forEach(scan)))
    .observe(document.body, { childList: true, subtree: true });

  document.addEventListener("pointerdown", (e) => {
    if (menu && !menu.node.contains(e.target) && e.target !== menu.anchor) close();
  }, true);
  // The log scrolls itself twice a second; only a scroll that moves the field moves the menu.
  document.addEventListener("scroll", (e) => {
    if (menu && !menu.node.contains(e.target) && (e.target === document || e.target.contains(menu.anchor))) place();
  }, true);
  addEventListener("resize", () => close());
  addEventListener("blur", () => close());
  document.addEventListener("focusout", () => setTimeout(() => {
    if (menu && document.activeElement !== menu.anchor) close();
  }));
})();
