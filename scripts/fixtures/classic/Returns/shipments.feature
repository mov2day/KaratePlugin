Feature: Returns
  Scenario: Read address
    * def address = { city: 'Berlin' }
    * match address.city == 'Berlin'
