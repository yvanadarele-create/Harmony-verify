-- Sign-in needs to know which organizations a user belongs to, and it has to
-- know before a tenant is set — that is the whole point of the question.
--
-- organization_memberships is tenant-scoped, so an unscoped read correctly
-- returns nothing. Rather than weaken that policy, this is the fourth and
-- final privileged door, with the same shape as the other three: one narrow
-- signature, filtered by the user id the caller has already authenticated.

CREATE OR REPLACE FUNCTION list_memberships(p_user_id uuid)
RETURNS TABLE (organization_id uuid, slug text, role_key text)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  SELECT m.organization_id, o.slug, m.role_key
  FROM organization_memberships m
  JOIN organizations o ON o.id = m.organization_id
  WHERE m.user_id = p_user_id
    AND o.status = 'active'
  ORDER BY o.created_at;
$$;

REVOKE ALL ON FUNCTION list_memberships(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_memberships(uuid) TO harmony_app;
