Feature: Customer
Scenario: Read customer
  Given url 'http://127.0.0.1:8099/users/42'
  When method get
  Then status 200
  And match response.id == 42
  And match response.name == '#string'
