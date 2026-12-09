// 생성한 IFC를 /bim 뷰어로 넘기는 브라우저 저장소(IndexedDB). 서버에는 남기지 않는다.
const DB = "buildlex-gen";
const STORE = "ifc";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function putIfc(key: string, value: { name: string; ifc: string }): Promise<void> {
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put({ ...value, at: Date.now() }, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function getIfc(key: string): Promise<{ name: string; ifc: string } | null> {
  const db = await open();
  const out = await new Promise<{ name: string; ifc: string } | null>((resolve, reject) => {
    const req = db.transaction(STORE).objectStore(STORE).get(key);
    req.onsuccess = () => resolve((req.result as { name: string; ifc: string } | undefined) ?? null);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return out;
}
