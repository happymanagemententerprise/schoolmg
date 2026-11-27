-- Remove the temporary gate add-on used for the live thumbprint test.
update public.schools
   set enabled_features = enabled_features - 'campus_gate'
 where id = 'ca6bba48-cfe8-47aa-aaa1-8834559a8c58';

select id, name, enabled_features
  from public.schools
 where id = 'ca6bba48-cfe8-47aa-aaa1-8834559a8c58';
