import { createContext, useContext } from 'react';
import { ApiFailure } from '../../api';

export const CollaborationAccess = createContext(false);
export const useCollaborationAccess = () => useContext(CollaborationAccess);

let owner: string | null = null;
export function setCollabOwner(id: string | null) {
  owner = id;
}
export function currentOwner() {
  if (!owner) throw new ApiFailure(403, 'admin_required');
  return owner;
}
