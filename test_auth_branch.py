import unittest
from unittest.mock import patch

import auth
from flask import Flask


class BranchAccessTests(unittest.TestCase):
    def setUp(self):
        self.user = {"role": "branch", "branch": "ALIMS MANJERI"}

    def test_branch_user_can_access_only_assigned_branch(self):
        self.assertTrue(auth.branch_allowed(self.user, " alims manjeri "))
        self.assertFalse(auth.branch_allowed(self.user, "ALIMS KOZHIKODE"))
        self.assertFalse(auth.branch_allowed(self.user, ""))

    def test_branch_listing_contains_only_assigned_branch(self):
        branches = ["ALIMS MANJERI", "ALIMS KOZHIKODE", "MANJERI"]
        self.assertEqual(auth.filter_branches(self.user, branches), ["ALIMS MANJERI"])

    def test_branch_user_must_have_a_branch_and_permissions(self):
        permissions = {"tabs": ["daily"], "download": False, "change_date": False}
        role, business, branch, _, normalized = auth._clean_user_fields({
            "role": "branch", "business": "ALIMS", "branch": "ALIMS MANJERI",
            "permissions": permissions,
        })
        self.assertEqual((role, business, branch), ("branch", "ALIMS", "ALIMS MANJERI"))
        self.assertEqual(normalized, permissions)

        with self.assertRaisesRegex(ValueError, "Choose a branch"):
            auth._clean_user_fields({"role": "branch", "business": "ALIMS"})
        with self.assertRaisesRegex(ValueError, "at least one window"):
            auth._clean_user_fields({
                "role": "branch", "business": "ALIMS", "branch": "ALIMS MANJERI",
            })

    def test_branch_must_belong_to_selected_business(self):
        with self.assertRaisesRegex(ValueError, "belonging to the selected business"):
            auth._clean_user_fields({
                "role": "branch", "business": "MAGNUS", "branch": "ALIMS MANJERI",
                "permissions": {"tabs": ["daily"]},
            })

    def test_branch_date_permission_is_honored(self):
        user = {
            "role": "branch",
            "permissions": {"tabs": ["daily"], "download": False, "change_date": True},
        }
        self.assertTrue(auth.can_change_date(user))
        user["permissions"]["change_date"] = False
        self.assertFalse(auth.can_change_date(user))

    def test_branch_users_are_never_forced_to_change_password(self):
        user = {
            "username": "branch-user", "role": "branch", "branch": "ALIMS MANJERI",
            "must_change_password": True,
        }
        self.assertFalse(auth.public_user(user)["must_change_password"])

        app = Flask(__name__)
        app.secret_key = "test-key"

        @app.get("/protected")
        @auth.login_required
        def protected():
            return "ok"

        with patch.object(auth, "current_user", return_value=user):
            response = app.test_client().get("/protected")
        self.assertEqual(response.status_code, 200)

    def test_existing_role_scope_rules_remain_unchanged(self):
        self.assertTrue(auth.branch_allowed({"role": "admin"}, "ANY BRANCH"))
        self.assertTrue(auth.branch_allowed({"role": "business", "business": "ALIMS"}, "ALIMS MANJERI"))
        self.assertTrue(auth.branch_allowed({"role": "business", "business": "ALIMS"}, "ALIMS BANGALORE"))
        self.assertTrue(auth.branch_allowed({"role": "business", "business": "ALIMS"}, "ALIMS KOZHIKODE"))
        self.assertTrue(auth.branch_allowed({"role": "business", "business": "ALIMS"}, "ALIMS ERNAKULAM"))
        self.assertFalse(auth.branch_allowed({"role": "business", "business": "ALIMS"}, "ALIMS THRISSUR"))
        self.assertFalse(auth.branch_allowed({"role": "business", "business": "ALIMS"}, "MAGNUS"))


class BusinessBranchUserManagementTests(unittest.TestCase):
    def setUp(self):
        app = Flask(__name__)
        app.secret_key = "test-key"
        app.register_blueprint(auth.bp)
        self.client = app.test_client()
        self.business_user = {
            "username": "alims-manager", "role": "business", "business": "ALIMS",
        }

    def test_business_user_lists_only_branch_users_in_own_business(self):
        accounts = [
            {"username": "alims-user", "role": "branch", "business": "ALIMS",
             "branch": "ALIMS MANJERI"},
            {"username": "magnus-user", "role": "branch", "business": "MAGNUS",
             "branch": "MANJERI"},
            {"username": "old-alims-user", "role": "branch", "business": "",
             "branch": "ALIMS KOZHIKODE"},
        ]
        with patch.object(auth, "current_user", return_value=self.business_user), \
                patch.object(auth, "list_users", return_value=accounts):
            response = self.client.get("/api/users")
        self.assertEqual(
            [user["username"] for user in response.get_json()],
            ["alims-user", "old-alims-user"],
        )

    def test_business_user_can_create_branch_users_only_in_own_business(self):
        body = {
            "username": "new-branch-user",
            "password": "SecurePass123",
            "role": "branch",
            "business": "ALIMS",
            "branch": "ALIMS MANJERI",
            "permissions": {"tabs": ["daily"], "download": False, "change_date": True},
            "must_change_password": True,
        }
        with patch.object(auth, "current_user", return_value=self.business_user), \
                patch.object(auth, "_read", return_value={"users": {}}), \
                patch.object(auth, "_write"):
            response = self.client.post("/api/users", json=body)
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.get_json()["business"], "ALIMS")
        self.assertFalse(response.get_json()["must_change_password"])

        body["username"] = "wrong-business-user"
        body["business"] = "MAGNUS"
        body["branch"] = "MANJERI"
        with patch.object(auth, "current_user", return_value=self.business_user):
            response = self.client.post("/api/users", json=body)
        self.assertEqual(response.status_code, 403)

        body["role"] = "developer"
        body["business"] = "ALIMS"
        with patch.object(auth, "current_user", return_value=self.business_user):
            response = self.client.post("/api/users", json=body)
        self.assertEqual(response.status_code, 403)

    def test_business_user_cannot_edit_or_delete_accounts(self):
        with patch.object(auth, "current_user", return_value=self.business_user):
            update = self.client.put("/api/users/branch-user", json={})
            delete = self.client.delete("/api/users/branch-user")
        self.assertEqual(update.status_code, 403)
        self.assertEqual(delete.status_code, 403)


if __name__ == "__main__":
    unittest.main()
