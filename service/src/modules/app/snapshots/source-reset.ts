// Restore code only. Never walk through or replace this project's PGlite data.
export const resetStudioSource = [
  "test ! -L /home/user/app",
  "mkdir -p /home/user/app",
  "test ! -L /home/user/app/pgdata",
  "find /home/user/app -mindepth 1 -maxdepth 1 ! -name pgdata -exec rm -rf -- {} +",
].join(" && ");
export const excludeStudioData = "--exclude='app/pgdata' --exclude='./app/pgdata'";
