import { FollowUpFilterMode } from '../types';

export function mergeFollowedUpIds(existing: Set<string>, newIds: string[]): Set<string> {
  const next = new Set(existing);
  for (let i = 0; i < newIds.length; i++) {
    if (newIds[i]) {
      next.add(newIds[i]);
    }
  }
  return next;
}

export function matchesFollowUpFilter(
  id: string,
  followedSetOrMap: Set<string> | Map<string, string>,
  mode: FollowUpFilterMode = 'all'
): boolean {
  if (mode === 'all') return true;
  const isFollowed = followedSetOrMap.has(id);
  return mode === 'followed' ? isFollowed : !isFollowed;
}

export function countFollowUpStats<T>(
  items: T[],
  getId: (item: T) => string,
  followedSetOrMap: Set<string> | Map<string, string>
): { total: number; followed: number; unfollowed: number } {
  let followed = 0;
  for (let i = 0; i < items.length; i++) {
    if (followedSetOrMap.has(getId(items[i]))) {
      followed++;
    }
  }
  return {
    total: items.length,
    followed,
    unfollowed: Math.max(0, items.length - followed)
  };
}
