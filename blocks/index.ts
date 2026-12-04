import { deleteUser } from "./deleteUser";
import { managementApiRequest } from "./managementApiRequest";
import {
  listGroupMembers,
  listGroups,
  listRoleUsers,
  listRoles,
} from "./rolesAndGroups";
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
  listRoles,
  listRoleUsers,
  listGroups,
  listGroupMembers,
  deleteUser,
  setUserBlocked,
  managementApiRequest,
} as const;
