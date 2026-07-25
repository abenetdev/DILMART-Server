const express = require("express");
const { adminMiddleware } = require("../../controllers/auth/auth-controller");
const { apiRateLimiter }  = require("../../middleware/rateLimiter");
const {
  getAllCustomers,
  getCustomerById,
  updateCustomer,
  suspendCustomer,
  activateCustomer,
  resetCustomerPassword,
  forceLogout,
  deleteCustomer,
  deleteReview,
} = require("../../controllers/admin/customers-controller");

const router = express.Router();

// All routes require admin JWT
router.use(adminMiddleware);

router.get("/",                                    apiRateLimiter, getAllCustomers);
router.get("/:id",                                 apiRateLimiter, getCustomerById);
router.patch("/:id",                               apiRateLimiter, updateCustomer);
router.patch("/:id/suspend",                       apiRateLimiter, suspendCustomer);
router.patch("/:id/activate",                      apiRateLimiter, activateCustomer);
router.patch("/:id/reset-password",                apiRateLimiter, resetCustomerPassword);
router.post("/:id/force-logout",                   apiRateLimiter, forceLogout);
router.delete("/:id",                              apiRateLimiter, deleteCustomer);
router.delete("/:customerId/reviews/:reviewId",    apiRateLimiter, deleteReview);

module.exports = router;
