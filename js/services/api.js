/**
 * Server-state service facade.
 *
 * UI code imports this module instead of reaching into a concrete backend.
 * The same method names are implemented by the demo adapter and the Supabase
 * adapter, which keeps the feature layer transport-agnostic.
 */

import { getBackend } from '../data/backend.js';

const call = (name) => (...args) => getBackend()[name](...args);

export const api = {
  // Auth & session
  signIn: call('signIn'),
  signUp: call('signUp'),
  signOut: call('signOut'),
  getSession: call('getSession'),
  getBootstrap: call('getBootstrap'),
  switchRole: call('switchRole'),
  updateProfile: call('updateProfile'),
  requestPasswordReset: call('requestPasswordReset'),
  resetPassword: call('resetPassword'),
  // Tickets
  listTickets: call('listTickets'),
  getTicket: call('getTicket'),
  createTicket: call('createTicket'),
  updateTicket: call('updateTicket'),
  transitionTicket: call('transitionTicket'),
  assignTicket: call('assignTicket'),
  reopenTicket: call('reopenTicket'),
  addComment: call('addComment'),
  uploadAttachment: call('uploadAttachment'),
  deleteAttachment: call('deleteAttachment'),
  suggestAgent: call('suggestAgent'),
  exportTickets: call('exportTickets'),
  // Dashboards & search
  getDashboard: call('getDashboard'),
  getAnalytics: call('getAnalytics'),
  search: call('search'),
  // Approvals
  listApprovals: call('listApprovals'),
  decideApproval: call('decideApproval'),
  // Assets
  listAssets: call('listAssets'),
  saveAsset: call('saveAsset'),
  retireAsset: call('retireAsset'),
  // Knowledge
  listArticles: call('listArticles'),
  getArticle: call('getArticle'),
  saveArticle: call('saveArticle'),
  deleteArticle: call('deleteArticle'),
  rateArticle: call('rateArticle'),
  // Notifications
  listNotifications: call('listNotifications'),
  markNotificationRead: call('markNotificationRead'),
  markAllNotificationsRead: call('markAllNotificationsRead'),
  dismissNotification: call('dismissNotification'),
  getNotificationPreferences: call('getNotificationPreferences'),
  updateNotificationPreferences: call('updateNotificationPreferences'),
  // Governance
  listAudit: call('listAudit'),
  exportAudit: call('exportAudit'),
  // Organisation administration
  listMembers: call('listMembers'),
  inviteUser: call('inviteUser'),
  updateMember: call('updateMember'),
  resendInvite: call('resendInvite'),
  listDepartments: call('listDepartments'),
  saveDepartment: call('saveDepartment'),
  deleteDepartment: call('deleteDepartment'),
  listTeams: call('listTeams'),
  saveTeam: call('saveTeam'),
  deleteTeam: call('deleteTeam'),
  addTeamMember: call('addTeamMember'),
  updateTeamMember: call('updateTeamMember'),
  removeTeamMember: call('removeTeamMember'),
  listCategories: call('listCategories'),
  saveCategory: call('saveCategory'),
  deleteCategory: call('deleteCategory'),
  getRequestCatalog: call('getRequestCatalog'),
  listSlaPolicies: call('listSlaPolicies'),
  saveSlaPolicy: call('saveSlaPolicy'),
  saveBusinessCalendar: call('saveBusinessCalendar'),
  getOrganisation: call('getOrganisation'),
  updateOrganisation: call('updateOrganisation'),
  listWorkflowRules: call('listWorkflowRules'),
  saveWorkflowRule: call('saveWorkflowRule'),
  toggleWorkflowRule: call('toggleWorkflowRule'),
  deleteWorkflowRule: call('deleteWorkflowRule'),
  // Platform
  listOrganisations: call('listOrganisations'),
  getOrganisationDetail: call('getOrganisationDetail'),
  decideOrganisation: call('decideOrganisation'),
  suspendOrganisation: call('suspendOrganisation'),
  reactivateOrganisation: call('reactivateOrganisation'),
  listSubscriptions: call('listSubscriptions'),
  updateSubscription: call('updateSubscription'),
  listPlans: call('listPlans'),
  requestSupportAccess: call('requestSupportAccess'),
  revokeSupportAccess: call('revokeSupportAccess'),
  listSupportGrants: call('listSupportGrants'),
  getPlatformHealth: call('getPlatformHealth'),
  listPlatformUsers: call('listPlatformUsers'),
  getPlatformAudit: call('getPlatformAudit'),
  getPlatformOverview: call('getPlatformOverview'),
  runSlaSweep: call('runSlaSweep')
};
