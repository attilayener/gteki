// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors

/** Keep a failed lazy build out of subsequent station updates until the scene is reopened. */
export function guardDepatoLoad(name: string, load: () => void, unload: () => void): () => boolean {
  let failed = false;
  return () => {
    if (failed) return false;
    try {
      load();
      return true;
    } catch (error) {
      failed = true;
      unload();
      console.error(`Failed to build ${name}`, error);
      return false;
    }
  };
}
