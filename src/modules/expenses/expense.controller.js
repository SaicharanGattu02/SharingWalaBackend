import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiResponse } from '../../utils/apiResponse.js';
import * as svc from './expense.service.js';

const ok = (res, data, message, status = 200) => res.status(status).json(new ApiResponse(status, data, message));

export const defaultCategories = asyncHandler(async (req, res) => ok(res, svc.getDefaultCategories(), 'Categories fetched'));

export const listGroups = asyncHandler(async (req, res) =>
  ok(res, await svc.listGroups(req.user.id, { includeArchived: req.query.archived === 'true' }), 'Expense books fetched'));
export const createGroup = asyncHandler(async (req, res) =>
  ok(res, await svc.createGroup(req.user.id, req.body), 'Expense book created', 201));
export const openLinkedGroup = asyncHandler(async (req, res) =>
  ok(res, await svc.openLinkedGroup(req.user.id, req.body), 'Trip expense book ready'));
export const getSolo = asyncHandler(async (req, res) => ok(res, await svc.getSoloGroup(req.user.id), 'Personal tracker fetched'));
export const join = asyncHandler(async (req, res) => ok(res, await svc.joinByCode(req.user.id, req.body.code), 'Joined expense book'));

export const getGroup = asyncHandler(async (req, res) => ok(res, await svc.getGroupDetail(req.params.id, req.user.id), 'Expense book fetched'));
export const updateGroup = asyncHandler(async (req, res) => ok(res, await svc.updateGroup(req.user.id, req.params.id, req.body), 'Expense book updated'));
export const deleteGroup = asyncHandler(async (req, res) => ok(res, await svc.deleteGroup(req.user.id, req.params.id), 'Expense book deleted'));

export const addMember = asyncHandler(async (req, res) => ok(res, await svc.addMember(req.user.id, req.params.id, req.body), 'Member added'));
export const removeMember = asyncHandler(async (req, res) =>
  ok(res, await svc.removeMember(req.user.id, req.params.id, req.params.userId), 'Member removed'));

export const addExpense = asyncHandler(async (req, res) => ok(res, await svc.addExpense(req.user.id, req.params.id, req.body), 'Expense added', 201));
export const updateExpense = asyncHandler(async (req, res) =>
  ok(res, await svc.updateExpense(req.user.id, req.params.id, req.params.expenseId, req.body), 'Expense updated'));
export const deleteExpense = asyncHandler(async (req, res) =>
  ok(res, await svc.deleteExpense(req.user.id, req.params.id, req.params.expenseId), 'Expense deleted'));

export const addSettlement = asyncHandler(async (req, res) =>
  ok(res, await svc.addSettlement(req.user.id, req.params.id, req.body), 'Settlement recorded', 201));
export const deleteSettlement = asyncHandler(async (req, res) =>
  ok(res, await svc.deleteSettlement(req.user.id, req.params.id, req.params.settlementId), 'Settlement removed'));

export const setBudgets = asyncHandler(async (req, res) => ok(res, await svc.setBudgets(req.user.id, req.params.id, req.body), 'Budget saved'));
export const addCategory = asyncHandler(async (req, res) => ok(res, await svc.addCategory(req.user.id, req.params.id, req.body), 'Category added', 201));
export const deleteCategory = asyncHandler(async (req, res) =>
  ok(res, await svc.deleteCategory(req.user.id, req.params.id, req.params.categoryId), 'Category deleted'));

export const groupInsights = asyncHandler(async (req, res) => ok(res, await svc.getGroupInsights(req.user.id, req.params.id), 'Insights fetched'));
export const myInsights = asyncHandler(async (req, res) => ok(res, await svc.getMyInsights(req.user.id, req.query), 'Insights fetched'));

export const searchPeople = asyncHandler(async (req, res) =>
  ok(res, await svc.searchPeople(req.user.id, { q: req.query.q, groupId: req.query.groupId }), 'People fetched'));
