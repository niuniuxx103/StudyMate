/** 课程库索引的纯展示逻辑：便于在无 UI 环境下校验目录匹配与对账口径。 */
import type { LibraryCourse, LibraryDir, LibraryIndex } from './env';

export function dirOfCourse(course: LibraryCourse, dirs: LibraryDir[]) {
  const suffix = `_${course.fingerprint.slice(0, 12).toLowerCase()}`;
  return dirs.find((dir) => dir.name.toLowerCase().endsWith(suffix)) || null;
}

/** 盘上有、库里没有对应 fingerprint 的目录 → 未登记 */
export function findUnregisteredDirs(index: LibraryIndex): LibraryDir[] {
  const courses = index.courses || [];
  return (index.dirs || []).filter(
    (dir) =>
      !courses.some((course) => dir.name.toLowerCase().endsWith(`_${course.fingerprint.slice(0, 12).toLowerCase()}`))
  );
}
