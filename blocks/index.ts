import { deleteUser } from "./deleteUser";
import { managementApiRequest } from "./managementApiRequest";
import {
  getUserBlock,
  getUserGroupsBlock,
  getUserRolesBlock,
  searchUsers,
  setUserBlocked,
} from "./users";

export const blocks = {
  searchUsers,
  getUser: getUserBlock,
  getUserRoles: getUserRolesBlock,
  getUserGroups: getUserGroupsBlock,
  deleteUser,
  setUserBlocked,
  managementApiRequest,
} as const;
