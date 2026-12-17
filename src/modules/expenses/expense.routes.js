import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import * as v from './expense.validation.js';
import * as c from './expense.controller.js';

// Mounted at /api/v1/expenses
const router = Router();
router.use(authenticate);

router.get('/categories', c.defaultCategories);
router.get('/solo', c.getSolo);
router.get('/people', c.searchPeople);
router.get('/insights/me', c.myInsights);

router.get('/groups', c.listGroups);
router.post('/groups', validate(v.createGroupSchema), c.createGroup);
router.post('/groups/link', validate(v.openLinkedGroupSchema), c.openLinkedGroup);
router.post('/groups/join', validate(v.joinSchema), c.join);

router.get('/groups/:id', c.getGroup);
router.patch('/groups/:id', validate(v.updateGroupSchema), c.updateGroup);
router.delete('/groups/:id', c.deleteGroup);

router.post('/groups/:id/members', validate(v.addMemberSchema), c.addMember);
router.delete('/groups/:id/members/:userId', c.removeMember);

router.post('/groups/:id/expenses', validate(v.expenseSchema), c.addExpense);
router.put('/groups/:id/expenses/:expenseId', validate(v.expenseSchema), c.updateExpense);
router.delete('/groups/:id/expenses/:expenseId', c.deleteExpense);

router.post('/groups/:id/settlements', validate(v.settlementSchema), c.addSettlement);
router.delete('/groups/:id/settlements/:settlementId', c.deleteSettlement);

router.put('/groups/:id/budgets', validate(v.budgetsSchema), c.setBudgets);
router.post('/groups/:id/categories', validate(v.categorySchema), c.addCategory);
router.delete('/groups/:id/categories/:categoryId', c.deleteCategory);

router.get('/groups/:id/insights', c.groupInsights);

export default router;
