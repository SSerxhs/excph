import fs from "fs";
import path from "path";

export const readRequiredBrowserVersion = (): string => {
  let directory = __dirname;
  while (true) {
    const packageFile = path.join(
      directory,
      "packages",
      "chrome",
      "package.json",
    );
    if (fs.existsSync(packageFile)) {
      const packageJson = JSON.parse(
        fs.readFileSync(packageFile, "utf8"),
      ) as { version?: unknown };
      if (
        typeof packageJson.version === "string" &&
        packageJson.version.length > 0
      ) {
        return packageJson.version;
      }
      throw new Error(`Browser package has no valid version: ${packageFile}`);
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      throw new Error(
        "Cannot locate packages/chrome/package.json for browser version validation.",
      );
    }
    directory = parent;
  }
};
