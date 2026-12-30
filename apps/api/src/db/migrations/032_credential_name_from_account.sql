-- Issuing a credential under the name on the learner's own account.
--
-- `issue_credential` (028) takes the recipient's name as an argument, which
-- was right for a seed or an administrator but wrong for a learner claiming
-- their own credential over HTTP: the application role cannot read `users`
-- (it is closed to it), and a name taken from the request would let anyone
-- put someone else's name on a credential they earned.
--
-- So this door reads the name inside the database, from the account of the
-- user who passed, and passes it to the existing function. Every rule of
-- issuance stays where it was: a passing FINAL attempt, a published
-- programme, one credential per learner per programme.

CREATE FUNCTION issue_credential_from_account(p_user_id uuid, p_programme_key text)
RETURNS TABLE (credential_id uuid, public_id text, issued boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE v_name text;
BEGIN
  SELECT btrim(full_name) INTO v_name FROM users WHERE id = p_user_id;
  IF v_name IS NULL OR v_name = '' THEN
    RAISE EXCEPTION 'the account has no name to put on a certificate'
      USING ERRCODE = 'null_value_not_allowed';
  END IF;
  RETURN QUERY SELECT * FROM issue_credential(p_user_id, p_programme_key, left(v_name, 200));
END
$$;

ALTER FUNCTION issue_credential_from_account(uuid, text) OWNER TO harmony_definer;
REVOKE ALL ON FUNCTION issue_credential_from_account(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION issue_credential_from_account(uuid, text) TO harmony_app;
