import { FormEvent, useEffect, useState } from "react";

interface Item {
  id: number;
  title: string;
  done: boolean;
}

// Example feature that shows the pattern end to end. Replace it with the real app.
export function App() {
  const [items, setItems] = useState<Item[]>([]);
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");

  const load = async () => {
    const res = await fetch("/api/items");
    if (!res.ok) return setError("Could not load items");
    setItems(await res.json());
  };
  useEffect(() => {
    void load();
  }, []);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    const res = await fetch("/api/items", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title }),
    });
    if (!res.ok) return setError((await res.json()).error ?? "Could not add item");
    setTitle("");
    setError("");
    await load();
  };

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", maxWidth: 480, margin: "3rem auto", padding: "0 1rem" }}>
      <h1>Items</h1>
      <form onSubmit={add} style={{ display: "flex", gap: 8 }}>
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="New item" style={{ flex: 1, padding: 8 }} />
        <button type="submit">Add</button>
      </form>
      {error && <p role="alert" style={{ color: "crimson" }}>{error}</p>}
      <ul>
        {items.map((i) => (
          <li key={i.id}>{i.title}</li>
        ))}
      </ul>
      {items.length === 0 && <p>Nothing yet.</p>}
    </main>
  );
}
