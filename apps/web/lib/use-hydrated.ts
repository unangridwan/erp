import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/**
 * Bernilai false sampai JavaScript halaman siap. Tombol kirim formulir publik dimatikan selama itu: tanpa `onSubmit`,
 * browser mengirim formulir sebagai GET sehingga kata sandi masuk ke URL (riwayat & log server).
 */
export const useHydrated = () =>
  useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
